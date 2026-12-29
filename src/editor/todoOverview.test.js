import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from './editorExtensions'
import { fromMarkdown, toMarkdown } from './markdown'
import { createOverviewSession } from './todoOverview'
import { reorderSections, movableSections } from './sectionReorder'

const mark = (text, type = 'todo') => '<span data-status="' + type + '">' + text + '</span>'
const remark = text => mark(text, 'remark')
const task = (text, type) => '<p>' + mark(text, type) + '</p>'
const chapter = (title, body) => '<h1>' + title + '</h1>' + body
const texts = rows => rows.map(i => i.text)
let ed, session, model, update
function load(html) {
  update = vi.fn()
  session = createOverviewSession()
  ed = new Editor({
    extensions: editorExtensions(),
    onUpdate: update,
    onTransaction({ editor, transaction, appendedTransactions }) {
      if (transaction.docChanged) model = session.read(editor.state.doc, [transaction, ...appendedTransactions])
    },
  })
  ed.chain().setContent(html, { emitUpdate: false }).setMeta('addToHistory', false).run()
}
afterEach(() => ed?.destroy())

it('无一级标题时不显示面板，嵌套标题不分区', () => {
  load('<blockquote><h1>内嵌</h1></blockquote><h2>次级</h2>' + task('甲'))
  expect(model.hasH1).toBe(false)
  expect(model.sections).toHaveLength(1)
})
it('同段行内格式合并，状态变化、普通文字、软换行与块边界断开，忽略纯空白', () => {
  load(chapter('甲', '<p>' + mark('一<strong>二</strong><u>三</u><em>四</em><a href="https://example.org">五</a>') +
    mark('六', 'ing') + '间隔' + mark('七<br>八', 'ing') + '</p>' + task('九', 'ing') + task('&nbsp;')))
  const [s] = model.visible
  expect(texts(s.items)).toEqual(['一二三四五', '六', '七', '八', '九'])
  expect(s.pending).toBe(5)
  for (const item of s.items) expect(model.doc.textBetween(item.from, item.to)).toBe(item.text)
})
it('只取祖先列表项直属的最近前置任务，不取同项、兄弟子列表和后文', () => {
  load(chapter('甲', '<ol><li><p>' + mark('一') + mark('二', 'ing') + '</p>' +
    '<ul><li>' + mark('子任务') + remark('同项') + '<ul><li>' + remark('孙') + '</li></ul></li>' +
    '<li>无状态<ul><li>' + remark('跨层') + '</li></ul></li></ul>' +
    '<p>' + mark('三') + '</p><ol><li>' + remark('末') + '</li></ol></li></ol>'))
  const [s] = model.visible
  expect(texts(s.items)).toEqual(['一', '二', '子任务', '三'])
  expect(s.items.map(i => texts(i.children))).toEqual([[], ['同项', '跨层'], ['孙'], ['末']])
  expect([s.pending, s.remarks]).toEqual([4, 4])
})
it('无父任务的备注独立展示，备注不能做父项，只有备注仍显示分组', () => {
  load(chapter('甲', task('旧')) + chapter('乙', '<ol><li>' + remark('顶层') +
    '<ul><li>' + remark('独立') + '</li></ul></li><li>普通<ul><li>' + remark('另一条') + '</li></ul></li></ol>'))
  const s = model.visible[1]
  expect(texts(s.items)).toEqual(['顶层', '独立', '另一条'])
  expect([s.pending, s.remarks]).toEqual([0, 3])
})

const resolved = '<ul><li>' + mark('已完成', 'done') + '<ol><li>' + remark('补充一') +
  '</li><li>' + remark('补充二') + '</li></ol></li></ul>'
it.each(['clear', 'done'])('解决任务在最后一条子备注 %s 后消失', action => {
  load(chapter('甲', resolved + task('不显示', 'done')))
  expect(model.visible[0]).toMatchObject({ pending: 0, remarks: 2 })
  for (const count of [2, 1]) {
    const [parent] = model.visible[0].items
    expect(parent.type).toBe('done')
    expect(parent.children).toHaveLength(count)
    const { from, to } = parent.children[0]
    const chain = ed.chain().setTextSelection({ from, to })
    if (action === 'clear') chain.unsetMark('status').run()
    else chain.setMark('status', { type: 'done' }).run()
  }
  expect(model.hasH1).toBe(true)
  expect(model.visible).toEqual([])
})

it('未分组、真实同名、空标题与重名各有独立 id，改名、移动及撤销不串组', () => {
  load(task('前') + chapter('未分组', task('真')) + chapter('', task('空')) +
    chapter('重复', task('一')) + chapter('重复', task('二')))
  const ids = () => model.visible.map(s => s.id)
  const [pre, real, blank, a, b] = ids()
  expect(new Set(ids()).size).toBe(5)
  expect(model.visible[2].title).toBe('未命名章节')
  ed.view.dispatch(ed.state.tr.insertText('字', model.visible[3].from + 1))
  expect(ids()).toEqual([pre, real, blank, a, b])
  expect(reorderSections(ed, model, b, 0)).toBe(true)
  expect(ids()).toEqual([pre, b, real, blank, a])
  expect(ed.commands.undo()).toBe(true)
  expect(ids()).toEqual([pre, real, blank, a, b])
  expect(model.visible[3].title).toBe('字重复')
  ed.commands.redo()
  expect(ids()).toEqual([pre, b, real, blank, a])
})
it('顶层节点整章单事务重排，保留前言、代码围栏、隐藏槽和列表，单步撤销', () => {
  const code = fromMarkdown('~~~text\n# 假标题\n~~~')
  load(task('前') + chapter('A', task('一') + code) + chapter('B', task('隐藏', 'done')) +
    chapter('C', resolved) + chapter('D', task('末', 'remark')))
  const before = ed.getJSON()
  const [pre, a, b, c, d] = model.sections
  expect(movableSections(model.sections)).toEqual([a, c, d])
  const dispatch = vi.spyOn(ed.view, 'dispatch')
  expect(reorderSections(ed, model, d.id, 0)).toBe(true)
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(update).toHaveBeenCalledTimes(1)
  // 原末段是列表，移动后 StarterKit 会在文末补回可输入的尾段。
  expect(ed.state.doc.content.content.slice(0, -1)).toEqual([pre, d, b, a, c].flatMap(s => s.nodes))
  expect(ed.state.doc.lastChild.toJSON()).toEqual({ type: 'paragraph' })
  expect(model.sections.map(s => s.title)).toEqual(['未分组', 'D', 'B', 'A', 'C'])
  ed.commands.undo()
  expect(ed.getJSON()).toEqual(before)
  expect(ed.commands.undo()).toBe(false)
})
it('向下拖到末尾只移动可见槽，组内排序跟随章节', () => {
  load(chapter('A', task('一') + task('二')) + chapter('B', '<p>普通</p>') + chapter('C', task('三')))
  const [a] = model.visible
  session.moveItem(a, a.items[0].id, 2)
  reorderSections(ed, model, a.id, 2)
  expect(model.sections.map(s => s.title)).toEqual(['未分组', 'C', 'B', 'A'])
  expect(texts(model.visible[1].items)).toEqual(['二', '一'])
})
it('隐式分组、隐藏组、原位、越界、过期模型都不分发事务', () => {
  load(task('前') + chapter('A', task('一')) + chapter('B', task('隐藏', 'done')) + chapter('C', task('二')))
  const [pre, a, b] = model.sections
  const dispatch = vi.spyOn(ed.view, 'dispatch')
  for (const [s, slot] of [[pre, 2], [b, 0], [a, -1], [a, 3], [a, 0], [a, 1]]) {
    expect(reorderSections(ed, model, s.id, slot)).toBe(false)
  }
  expect(reorderSections(ed, { ...model, doc: null }, a.id, 2)).toBe(false)
  expect(dispatch).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()
})
it('组内排序携带子备注，禁止跨组和子备注，零事务、零更新、重开复原', () => {
  load(task('一') + task('二', 'ing') + resolved + task('独立', 'remark') + chapter('甲', task('别组')))
  const [s, other] = model.visible
  const before = toMarkdown(ed.getHTML())
  const dispatch = vi.spyOn(ed.view, 'dispatch')
  const parent = s.items[2]
  expect(session.moveItem(s, parent.children[0].id, 0)).toBe(false)
  expect(session.moveItem(s, other.items[0].id, 0)).toBe(false)
  expect(session.moveItem(s, parent.id, -1)).toBe(false)
  expect(session.moveItem(s, parent.id, 0)).toBe(true)
  expect(session.moveItem(s, s.items[3].id, 1)).toBe(true)
  expect(texts(s.items)).toEqual(['已完成', '独立', '一', '二'])
  expect(texts(s.items[0].children)).toEqual(['补充一', '补充二'])
  expect(dispatch).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()
  expect(toMarkdown(ed.getHTML())).toBe(before)
  expect(ed.getHTML()).not.toContain('data-order')
  expect(texts(createOverviewSession().read(ed.state.doc).visible[0].items)).toEqual(['一', '二', '已完成', '独立'])
})
it('组内重名任务改字、增删保留相对顺序，新增项按正文顺序追加', () => {
  load(chapter('甲', task('相同') + task('乙') + task('相同')))
  const group = () => model.visible[0]
  const [a, b, c] = group().items
  session.moveItem(group(), c.id, 0)
  ed.view.dispatch(ed.state.tr.insertText('新', c.from + 1))
  expect(texts(group().items)).toEqual(['相新同', '相同', '乙'])
  ed.commands.insertContentAt(a.from - 1, task('前') + task('后'))
  expect(texts(group().items)).toEqual(['相新同', '相同', '乙', '前', '后'])
  const removed = group().items.find(item => item.id === b.id)
  ed.view.dispatch(ed.state.tr.delete(removed.from - 1, removed.to + 1))
  expect(texts(group().items)).toEqual(['相新同', '相同', '前', '后'])
})

it('在任务起点输入、整条替换、修改状态均不丢排序', () => {
  load(chapter('甲', task('一') + task('二')))
  const group = () => model.visible[0]
  const id = group().items[1].id
  session.moveItem(group(), id, 0)
  const first = () => group().items[0]
  ed.view.dispatch(ed.state.tr.insertText('第', first().from))
  expect(first()).toMatchObject({ id, text: '第二' })
  ed.view.dispatch(ed.state.tr.insertText('改名', first().from, first().to))
  expect(first()).toMatchObject({ id, text: '改名' })
  ed.chain().setTextSelection({ from: first().from, to: first().to }).setMark('status', { type: 'remark' }).run()
  expect(first()).toMatchObject({ id, type: 'remark' })
})

it('正文手柄模式可拖动无待办的隐藏 H1，不影响总览模式规则', () => {
  load(chapter('A', task('一')) + chapter('B', '<p>纯文字无状态</p>') + chapter('C', task('二')))
  const b = model.sections[2]
  expect(reorderSections(ed, model, b.id, 0, true)).toBe(false)
  expect(reorderSections(ed, model, b.id, 0, false)).toBe(true)
  expect(model.sections.slice(1).map(s => s.title)).toEqual(['B', 'A', 'C'])
  ed.commands.undo()
  expect(model.sections.slice(1).map(s => s.title)).toEqual(['A', 'B', 'C'])
})
