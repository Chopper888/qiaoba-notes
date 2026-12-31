import { describe, expect, it, afterEach, vi } from 'vitest'
import { editorExtensions } from './editorExtensions'
import { Editor } from '@tiptap/core'
import { toMarkdown, fromMarkdown } from './markdown'
import { createOverviewSession } from './todoOverview'
import { reorderSections } from './sectionReorder'

let ed
const make = html => {
  ed = new Editor({ extensions: editorExtensions() })
  ed.chain().setContent(html, { emitUpdate: false }).setMeta('addToHistory', false).run()
  return ed
}
afterEach(() => ed?.destroy())
function reload() {
  const md = toMarkdown(ed.getHTML())
  const before = ed.getJSON()
  ed.commands.setContent(fromMarkdown(md), { emitUpdate: false })
  expect(ed.getJSON(), md).toEqual(before)
  expect(toMarkdown(ed.getHTML())).toBe(md)
}
function pos(text) {
  let p
  ed.state.doc.descendants((n, i) => { if (n.text === text) p = i })
  return p
}
function key(key, shiftKey = false) {
  ed.view.someProp('handleKeyDown', fn => fn(ed.view, new KeyboardEvent('keydown', { key, shiftKey })))
}
describe('编辑、保存、重开', () => {
  it.each([
    '<p>甲</p><p></p><p>乙</p>',
    '<p></p><p>甲</p><p></p><p></p>',
    '<p>甲<br></p>', '<p>甲<br><br>乙</p>', '<p><br></p>', '<p><br>乙</p>',
    '<h1>甲<br>乙</h1>',
    '<ol><li>甲<br>乙</li><li></li></ol>',
    '<ol><li>甲</li></ol><p></p><ol><li>乙</li></ol>',
    '<ol><li>甲</li></ol><ul><li>乙</li></ul>',
    '<ol><li><p>甲</p><p>乙</p></li></ol>',
    '<ol><li>甲<ul><li>乙</li><li>丙</li></ul></li><li>丁</li></ol>',
    '<p>甲</p><img src="x"><p></p><p>乙</p>',
    '<ul><li>甲</li><li></li></ul>',
    '<ol><li>甲<ol><li></li></ol></li></ol>',
  ])('%s', html => {make(html);reload()})
  it('载入不发更新，也不会撤销到空白', () => {
    const update = vi.fn()
    ed = new Editor({ extensions: editorExtensions(), onUpdate: update })
    ed.chain().setContent(fromMarkdown('甲\n\n\n\n乙'), {emitUpdate:false}).setMeta('addToHistory',false).run()
    expect(update).not.toHaveBeenCalled()
    expect(ed.commands.undo()).toBe(false)
  })
  it('Enter 新段，Shift+Enter 保留当前编号', () => {
    make('<ol><li>甲乙</li></ol>')
    ed.commands.setTextSelection(pos('甲乙') + 1)
    key('Enter',true)
    expect(ed.getHTML()).toContain('甲<br>乙')
    key('Enter')
    expect(ed.state.doc.firstChild.childCount).toBe(2)
    reload()
  })
  it('末尾空项退出列表', () => {
    make('<ol><li>甲</li></ol>')
    ed.commands.setTextSelection(pos('甲')+1)
    key('Enter');key('Enter')
    expect(ed.state.selection.$from.depth).toBe(1)
    reload()
  })
})
describe('标准 Markdown 空一级标题', () => {
  it.each([
    ['<h1></h1>', '#'],
    ['<h1></h1><h1>乙</h1>', '#\n\n# 乙'],
    ['<p>甲</p><h1></h1><p>乙</p>', '甲\n\n#\n\n乙'],
    ['<p>甲</p><h1></h1>', '甲\n\n#'],
    ['<h1></h1>'.repeat(3), '#\n\n#\n\n#'],
    ['<h1>甲</h1><p></p><h1></h1><p>乙</p>', '# 甲\n\n<span data-qb-empty="1"></span>\n\n#\n\n乙'],
  ])('%s 保留空标题和段落边界', (html, md) => {
    make(html)
    expect(toMarkdown(ed.getHTML())).toBe(md)
    reload()
  })
  it('空白标题也使用独占一行的 #', () => {
    expect(toMarkdown('<h1>  </h1><p>正文</p>')).toBe('#\n\n正文')
  })
  it('拖动空标题连同正文，两次重开后章节和空行不漂移', () => {
    make('<h1>甲</h1><p>甲文</p><h1></h1><p>乙文</p><h1>丙</h1><p>丙文</p>')
    const session = createOverviewSession()
    const model = session.read(ed.state.doc)
    expect(reorderSections(ed, model, model.sections[2].id, 0, false)).toBe(true)
    for (let i = 0; i < 2; i++) {
      reload()
      expect(toMarkdown(ed.getHTML())).toBe('#\n\n乙文\n\n# 甲\n\n甲文\n\n# 丙\n\n丙文')
      const section = session.read(ed.state.doc).sections[1]
      expect(section.nodes.map(n => n.textContent)).toEqual(['', '乙文'])
    }
  })
})
describe('Tab', () => {
  it.each(['<h1>章节</h1>', '<h2>章节</h2>', '<h3>章节</h3>'])('禁止跨标题 %s', divider => {
    make('<ol><li>甲</li></ol>'+divider+'<ol><li>乙</li></ol>')
    ed.commands.setTextSelection(pos('乙'))
    const before = ed.getJSON()
    key('Tab')
    expect(ed.getJSON()).toEqual(before)
  })
  it('嵌套首项不越界', () => {
    make('<ol><li>甲<ol><li>乙</li></ol></li></ol>')
    ed.commands.setTextSelection(pos('乙'))
    const before = ed.getJSON()
    key('Tab')
    expect(ed.getJSON()).toEqual(before)
  })
  it.each(['','<li>丁</li>'])('跨段多选移动全部，保留光标和撤销 %s', rest => {
    make('<ol><li>甲</li></ol><p>正文</p><ol><li>乙</li><li>丙</li>'+rest+'</ol>')
    const before = ed.getJSON()
    ed.commands.setTextSelection({from:pos('乙'),to:pos('丙')+1})
    key('Tab')
    expect(ed.state.doc.firstChild.firstChild.lastChild.textContent).toBe('乙丙')
    expect(ed.state.selection.from).toBe(pos('乙'))
    expect(ed.state.selection.to).toBe(pos('丙')+1)
    expect(ed.commands.undo()).toBe(true)
    expect(ed.getJSON()).toEqual(before)
  })
})

describe('连续编辑和光标恢复', () => {
  it('Enter + Tab 后在子项输入，再用 Shift + Tab 退回', () => {
    make('<ol><li>甲</li></ol>')
    ed.commands.setTextSelection(pos('甲') + 1)
    key('Enter')
    key('Tab')
    ed.commands.insertContent('乙')
    expect(ed.state.selection.$from.depth).toBe(5)
    reload()
    ed.commands.setTextSelection(pos('乙') + 1)
    key('Tab', true)
    expect(ed.state.selection.$from.depth).toBe(3)
    expect(ed.state.doc.firstChild.childCount).toBe(2)
    reload()
  })
  it('跨段接入已有子列表，光标仍在移动的项目中', () => {
    make('<ol><li>甲<ol><li>已有</li></ol></li></ol><p>正文</p><ol><li>乙</li></ol>')
    ed.commands.setTextSelection(pos('乙') + 1)
    key('Tab')
    expect(ed.state.selection.from).toBe(pos('乙') + 1)
    expect(ed.state.doc.firstChild.firstChild.lastChild.childCount).toBe(2)
    reload()
  })
  it('标题行尾回车切换到正文', () => {
    make('<h1>标题</h1>')
    ed.commands.setTextSelection(pos('标题') + 2)
    key('Enter')
    expect(ed.state.selection.$from.parent.type.name).toBe('paragraph')
    ed.commands.insertContent('正文')
    reload()
  })
  it('多次重开不增加空段', () => {
    make('<p>甲<br><br>乙</p><p></p><p></p><p>丙</p>')
    for (let i = 0; i < 5; i++) reload()
  })
})

describe('任务状态的 Markdown 兼容', () => {
  it.each(['ing', 'todo', 'done', 'remark'])('%s 保留状态，不保存图标或排序', type => {
    const span = '<span data-status="' + type + '">跟进</span>'
    make('<p>' + span + '</p>')
    expect(toMarkdown(ed.getHTML())).toBe(span)
    reload()
  })
  it('列表父任务、子备注和混合格式可重开', () => {
    make('<h1>项目</h1><ol><li><span data-status="done">完成</span><ul><li><span data-status="remark">记得<strong>通知</strong>甲</span></li></ul></li></ol>')
    reload()
  })
})
