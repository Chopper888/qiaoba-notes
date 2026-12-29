import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from './editorExtensions'
import { statusRuns } from './statusMark'

let ed
const marked = (type, text) => '<span data-status="' + type + '">' + text + '</span>'
function load(html, offset) {
  ed = new Editor({ extensions: editorExtensions() })
  ed.chain().setContent(html, { emitUpdate: false }).setMeta('addToHistory', false).run()
  let start
  ed.state.doc.descendants((n, p) => { if (n.isTextblock) start ??= p + 1 })
  ed.commands.setTextSelection(start + offset)
}
afterEach(() => ed?.destroy())

function enter(options = {}) {
  const e = new KeyboardEvent('keydown', { key: 'Enter', ...options })
  ed.view.someProp('handleKeyDown', fn => fn(ed.view, e))
}
function runs() {
  const result = []
  ed.state.doc.descendants((n, pos) => {
    if (n.isTextblock) result.push(...statusRuns(n, pos + 1).map(r => [r.type, r.text]))
  })
  return result
}

const blocks = {
  p: t => '<p>' + t + '</p>',
  h1: t => '<h1>' + t + '</h1>',
  ol: t => '<ol><li>' + t + '</li></ol>',
  ul: t => '<ul><li>' + t + '</li></ul>',
}
const keys = { Enter: {}, ShiftEnter: { shiftKey: true }, CtrlEnter: { ctrlKey: true } }

describe.each(['ing', 'todo', 'done', 'remark'])('%s', type => {
  it('不回车时行尾打字仍继承状态', () => {
    load(blocks.p(marked(type, '甲乙')), 2)
    ed.view.dispatch(ed.state.tr.insertText('丙'))
    expect(runs()).toEqual([[type, '甲乙丙']])
  })
  it('输入法确认不拆行或清标记', () => {
    load(blocks.ol(marked(type, '甲乙')), 1)
    const before = ed.state.doc
    enter({ isComposing: true })
    expect(ed.state.doc).toBe(before)
    expect(ed.commands.undo()).toBe(false)
  })
  for (const [block, wrap] of Object.entries(blocks)) {
    for (const [key, options] of Object.entries(keys)) {
      it.each([0, 1, 2])(block + ' ' + key + ' 光标位置 %i', pos => {
        load(wrap(marked(type, '甲乙')), pos)
        const before = ed.getJSON()
        const update = vi.fn()
        ed.on('update', update)
        enter(options)
        expect(update).toHaveBeenCalledTimes(1)
        expect(runs()).toEqual([[type, pos === 1 ? '甲' : '甲乙']])
        const { $from } = ed.state.selection
        if (key === 'Enter') {
          expect($from.parentOffset).toBe(0)
          if (block === 'ol' || block === 'ul') expect(ed.state.doc.firstChild.childCount).toBe(2)
          if (block === 'h1' && pos === 2) expect($from.parent.type.name).toBe('paragraph')
        } else {
          expect($from.nodeBefore.type.name).toBe('hardBreak')
        }
        if (pos > 0) {
          expect(ed.state.schema.marks.status.isInSet(ed.state.storedMarks ?? $from.marks())).toBeFalsy()
        }
        expect(ed.commands.undo()).toBe(true)
        expect(ed.getJSON()).toEqual(before)
        expect(ed.commands.undo()).toBe(false)
      })
    }
  }
  it.each(Object.keys(keys))('%s 只清除本任务后半段，保留独立任务和行内格式', key => {
    const tail = '<strong>乙</strong><em>丙</em><u>丁</u><a href="https://example.org">戊</a>'
    load(blocks.ul(marked(type, '甲' + tail) + '、' + marked(type, '己') + '<br>' + marked('remark', '庚')), 1)
    const before = ed.getJSON()
    enter(keys[key])
    expect(runs()).toEqual([[type, '甲'], [type, '己'], ['remark', '庚']])
    const formats = {}
    ed.state.doc.descendants(n => { if (n.isText) formats[n.text] = n.marks.map(m => m.type.name) })
    expect(formats).toMatchObject({ 乙: ['bold'], 丙: ['italic'], 丁: ['underline'], 戊: ['link'] })
    ed.commands.undo()
    expect(ed.getJSON()).toEqual(before)
  })
})

it('行末打字后立即拆行，撤销一次保留刚才的输入', () => {
  load(blocks.p(marked('todo', '甲')), 1)
  ed.view.dispatch(ed.state.tr.insertText('乙'))
  const before = ed.getJSON()
  enter()
  ed.commands.undo()
  expect(ed.getJSON()).toEqual(before)
})

it('交界处保留下一个不同状态的任务，新输入没有状态', () => {
  load(blocks.p(marked('ing', '甲') + marked('remark', '乙')), 1)
  enter()
  ed.view.dispatch(ed.state.tr.insertText('新'))
  expect(runs()).toEqual([['ing', '甲'], ['remark', '乙']])
})

it('仅有 storedMarks 的空行也会清除状态', () => {
  load('<p></p>', 0)
  ed.commands.setMark('status', { type: 'remark' })
  enter()
  ed.view.dispatch(ed.state.tr.insertText('新'))
  expect(runs()).toEqual([])
})
