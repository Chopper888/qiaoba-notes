import { afterEach, describe, expect, it } from 'vitest'
import { editorExtensions } from './editorExtensions'
import { Editor } from '@tiptap/core'
import { toMarkdown, fromMarkdown } from './markdown'

let ed
function load(html) {
  ed = new Editor({ extensions: editorExtensions() })
  ed.chain().setContent(html, { emitUpdate: false }).setMeta('addToHistory', false).run()
}
afterEach(() => ed?.destroy())

function paragraph(i, end = false) {
  const rows = []
  ed.state.doc.descendants((node, p) => {
    if (node.type.name === 'paragraph') rows.push(p + 1 + (end ? node.content.size : 0))
  })
  ed.commands.setTextSelection(rows[i])
}
function key(key) {
  ed.view.someProp('handleKeyDown', fn => fn(ed.view, new KeyboardEvent('keydown', { key })))
}
function starts() {
  const found = []
  ed.state.doc.descendants(n => { if (n.type.name === 'orderedList') found.push(n.attrs.start) })
  return found
}
function roundTrip() {
  const before = ed.getJSON()
  const md = toMarkdown(ed.getHTML())
  ed.commands.setContent(fromMarkdown(md), { emitUpdate: false })
  expect(ed.getJSON(), md).toEqual(before)
}

const before = '<h1>试试缩进</h1><ol><li>准备工作</li><li>开始记录</li></ol>'
const after = '<ol><li>下一组</li></ol>'
const blank = '<p></p>'
const outer = items => '<ol><li>准备工作<ol>' + items + '</ol></li><li>开始记录</li></ol>'
const four = '<li>四<ul><li>检查清单</li><li>确认时间</li></ul></li>'
const middle = '<li>一</li><li>二</li><li></li>' + four

describe('空行和编号', () => {
  it('图一：正文后有空段，新输入的空编号从 1 开始', () => {
    load(before + '<p>说明</p><p></p><ol><li></li></ol>')
    expect(starts()).toEqual([1, 1])
    roundTrip()
  })
  it('填入正文后恢复续号，撤销也会恢复断号', () => {
    load(before + blank + after)
    expect(starts()).toEqual([1, 1])
    paragraph(2)
    ed.commands.insertContent('说明')
    expect(starts()).toEqual([1, 3])
    ed.commands.undo()
    expect(starts()).toEqual([1, 1])
  })
  it('段内软换行不会重置编号', () => {
    load(before + '<p>说明<br>续行</p>' + after)
    expect(starts()).toEqual([1, 3])
  })
  it.each(['Backspace', 'Delete'])('%s 逐个删除空段直到最后一个才恢复连续编号', k => {
    load(before + blank + blank + after)
    paragraph(2)
    key(k)
    expect(starts()).toEqual([1, 1])
    paragraph(2)
    key(k)
    expect(ed.state.doc.textContent).toBe('试试缩进准备工作开始记录下一组')
    expect(ed.state.doc.child(1).childCount).toBe(3)
    roundTrip()
  })
  it.each([['Backspace', 3], ['Delete', 1]])('在相邻编号行用 %s 只删除空段', (k, i) => {
    load(before + blank + after)
    paragraph(i, k === 'Delete')
    key(k)
    expect(ed.state.doc.child(1).childCount).toBe(3)
    expect(ed.state.doc.textContent).toBe('试试缩进准备工作开始记录下一组')
    roundTrip()
  })
})

describe('只删一行编号', () => {
  it.each([['Backspace',3],['Delete',3],['Backspace',4],['Delete',2]])('%s 位于第 %i 个段落', (k,i) => {
    load(outer(middle))
    const doc = ed.getJSON()
    paragraph(i, k === 'Delete')
    key(k)
    const list = ed.state.doc.firstChild
    expect(list.childCount).toBe(2)
    expect(list.firstChild.lastChild.childCount).toBe(3)
    expect(list.firstChild.lastChild.lastChild.toJSON()).toEqual(doc.content[0].content[0].content[1].content[3])
    expect(list.lastChild.textContent).toBe('开始记录')
    ed.commands.undo()
    expect(ed.getJSON()).toEqual(doc)
    ed.commands.redo()
    roundTrip()
  })
  it.each(['Backspace','Delete'])('%s 最后一条空子项只移除空列表', k => {
    load(outer('<li></li>'))
    paragraph(1)
    key(k)
    expect(ed.state.doc.firstChild.childCount).toBe(2)
    expect(ed.state.doc.firstChild.firstChild.childCount).toBe(1)
    roundTrip()
  })
  it('图三：空段跟在嵌套列表后，删除时保留前面所有层级', () => {
    load('<ol><li><p>甲</p><ol><li>23</li><li>345<ol><li>23</li><li>23</li></ol></li></ol><p></p></li><li>566</li></ol>')
    paragraph(5)
    key('Backspace')
    expect(ed.state.doc.firstChild.firstChild.childCount).toBe(2)
    expect(ed.state.doc.firstChild.lastChild.textContent).toBe('566')
    expect(ed.state.doc.firstChild.firstChild.lastChild.lastChild.lastChild.childCount).toBe(2)
    roundTrip()
  })
})

describe('嵌套列表边界', () => {
  it('子层空段仅重置本层，清除后恢复同级续号', () => {
    load('<ol><li><p>父项</p><ol><li>子甲</li></ol><p></p><ol><li>子乙</li></ol></li><li>父乙</li></ol>')
    expect(starts()).toEqual([1, 1, 1])
    roundTrip()
    paragraph(2)
    key('Backspace')
    expect(ed.state.doc.firstChild.childCount).toBe(2)
    expect(ed.state.doc.firstChild.firstChild.lastChild.childCount).toBe(2)
    roundTrip()
  })
  it('图三：上方含三级列表，从下方 566 的行首退格仅去空行', () => {
    load('<ol><li>准备工作<ol><li>23</li><li>23</li><li>345<ol><li>23</li><li>23</li></ol></li></ol></li></ol><p></p><ol><li>566</li></ol>')
    const first = ed.state.doc.firstChild.firstChild
    paragraph(7)
    key('Backspace')
    expect(ed.state.doc.firstChild.firstChild.eq(first)).toBe(true)
    expect(ed.state.doc.firstChild.lastChild.textContent).toBe('566')
    expect(ed.state.selection.$from.parent.textContent).toBe('566')
    roundTrip()
  })
  it.each(['Backspace', 'Delete'])('%s 保留前后空编号及后方嵌套内容', k => {
    load(outer('<li></li><li></li><li></li><li><p></p><ol><li>地方<ul><li>检查清单</li></ul></li></ol></li>'))
    const fourth = ed.state.doc.firstChild.firstChild.lastChild.child(3)
    paragraph(3)
    key(k)
    const sub = ed.state.doc.firstChild.firstChild.lastChild
    expect(sub.childCount).toBe(3)
    expect(sub.child(2).eq(fourth)).toBe(true)
    expect(ed.state.selection.$from.depth).toBe(5)
    roundTrip()
  })
  it('只删选中文字，不跨级调整', () => {
    load(outer('<li>一</li><li>二</li><li>文字</li>'+four))
    paragraph(3)
    const from = ed.state.selection.from
    ed.commands.setTextSelection({from, to: from+2})
    key('Backspace')
    expect(ed.state.doc.firstChild.firstChild.lastChild.childCount).toBe(4)
    expect(ed.state.doc.firstChild.firstChild.lastChild.child(2).textContent).toBe('')
    key('Backspace')
    expect(ed.state.doc.firstChild.firstChild.lastChild.childCount).toBe(3)
    roundTrip()
  })
})

it.each(['Backspace', 'Delete'])('空编号带子项时，%s 不擅自改变子项归属', k => {
  load(outer('<li>一</li><li>二</li><li><p></p><ol><li>地方</li></ol></li>'+four))
  const before = ed.getJSON()
  paragraph(3)
  key(k)
  expect(ed.getJSON()).toEqual(before)
  roundTrip()
})

it.each(['ol', 'ul'])('%s 带状态拆项，Tab 进退和空项退出保持正常', tag => {
  load('<' + tag + '><li><span data-status="remark">补充</span></li></' + tag + '>')
  paragraph(0, true)
  key('Enter')
  expect(ed.state.doc.firstChild.childCount).toBe(2)
  key('Tab')
  expect(ed.state.selection.$from.depth).toBe(5)
  ed.view.dispatch(ed.state.tr.insertText('普通子项'))
  expect(ed.state.selection.$from.nodeBefore.marks).toEqual([])
  roundTrip()
  paragraph(1, true)
  key('Enter')
  key('Enter')
  expect(ed.state.selection.$from.depth).toBe(3)
  key('Enter')
  expect(ed.state.selection.$from.depth).toBe(1)
  roundTrip()
})
