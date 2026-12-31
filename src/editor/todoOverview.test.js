import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from './editorExtensions'
import { fromMarkdown, toMarkdown } from './markdown'
import { createOverviewSession, overviewDisplay, pruneCollapsed, sectionAction } from './todoOverview'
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

it.each(['<p></p>', task('待办'), '<h2>二级</h2><h3>三级</h3>', '<blockquote><h1>内嵌</h1></blockquote>' + task('待办')])(
  '无顶层 H1，普通隐藏，进度表优先提示缺少标题 %s', html => {
    load(html)
    expect(overviewDisplay(model, false)).toBeNull()
    expect(overviewDisplay(model, true)).toEqual({ sections: [], emptyText: '暂无一级标题（#）' })
  })

it('全部无子项时普通显示空态，进度表列出正文、已解决、无正文、空标题', () => {
  load('<p>前言</p>' + chapter('正文', '<p>内容</p>') + chapter('完成', task('已办', 'done')) +
    chapter('空章', '') + chapter('', ''))
  expect(overviewDisplay(model, false)).toEqual({ sections: [], emptyText: '当前没有待处理事项 ✓' })
  const { sections } = overviewDisplay(model, true)
  expect(sections.map(s => s.title)).toEqual(['正文', '完成', '空章', '未命名章节'])
  expect(sectionAction(model.sections[0])).toBeNull()
  for (const s of sections) {
    expect(sectionAction(s)).toBe('jump')
    expect(s).toMatchObject({ pending: 0, remarks: 0, items: [] })
  }
})

it('同名组按身份显示，隐式未分组有子项才出现，备注也可折叠', () => {
  load(task('前') + chapter('未分组', task('真')) + chapter('重复', '') + chapter('重复', task('记', 'remark')))
  const [pre, real, blank, memo] = model.sections
  expect(pre.id).toBe(0)
  expect(new Set(model.sections.map(s => s.id)).size).toBe(4)
  expect(overviewDisplay(model, false).sections).toEqual([pre, real, memo])
  expect(overviewDisplay(model, true).sections).toEqual([pre, real, blank, memo])
  expect(model.sections.map(sectionAction)).toEqual(['toggle', 'toggle', 'jump', 'toggle'])
})

it('空组裁剪折叠态，恢复任务自动展开，删除标题也移除折叠记录', () => {
  load(task('前') + chapter('甲', task('一')) + chapter('乙', task('二')))
  const [pre, a, b] = model.sections
  const collapsed = new Set([pre.id, a.id, b.id])
  const { from, to } = a.items[0]
  ed.chain().setTextSelection({ from, to }).setMark('status', { type: 'done' }).run()
  const kept = pruneCollapsed(collapsed, model.sections)
  expect(kept).toEqual(new Set([0, b.id]))
  expect(collapsed.size).toBe(3)
  ed.commands.undo()
  expect(model.visible[1].id).toBe(a.id)
  expect(pruneCollapsed(kept, model.sections).has(a.id)).toBe(false)
  ed.view.dispatch(ed.state.tr.delete(b.from, b.from + b.nodes[0].nodeSize))
  expect(pruneCollapsed(kept, model.sections)).toEqual(new Set([0]))
})

it('切换模式保留会话内排序和有效折叠记录，不触发正文编辑', () => {
  load(task('前') + chapter('甲', task('一') + task('二')) + chapter('', ''))
  const [pre, a] = model.visible
  session.moveItem(a, a.items[1].id, 0)
  const collapsed = new Set([pre.id, a.id])
  for (const mode of [false, true, false]) {
    const { sections } = overviewDisplay(model, mode)
    expect(texts(sections[1].items)).toEqual(['二', '一'])
    expect(pruneCollapsed(collapsed, sections)).toEqual(collapsed)
  }
  expect(update).not.toHaveBeenCalled()
  expect(ed.commands.undo()).toBe(false)
})

it.each([
  [false, 2, ['未分组', '乙', '未命名章节', '甲']],
  [true, 3, ['未分组', '未命名章节', '乙', '甲']],
])('进度表=%s 总览按展示槽位重排，前言固定，单步撤销', (mode, slot, expected) => {
  load(task('前') + chapter('甲', task('一')) + chapter('', '<p>正文</p>') + chapter('乙', task('二')))
  const before = ed.getJSON()
  const [pre, a] = overviewDisplay(model, mode).sections
  expect(reorderSections(ed, model, pre.id, slot, !mode)).toBe(false)
  expect(reorderSections(ed, model, a.id, slot, !mode)).toBe(true)
  expect(model.sections.map(s => s.title)).toEqual(expected)
  expect(model.sections.find(s => s.title === '未命名章节').nodes[1].textContent).toBe('正文')
  expect(update).toHaveBeenCalledOnce()
  expect(ed.commands.undo()).toBe(true)
  expect(ed.getJSON()).toEqual(before)
  expect(ed.commands.undo()).toBe(false)
})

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
