import { closeHistory } from '@tiptap/pm/history'

export function splitSections(doc) {
  let current = { implicit: true, title: '未分组', from: 0, nodes: [] }
  const sections = [current]
  doc.forEach((node, from) => {
    if (node.type.name === 'heading' && node.attrs.level === 1) {
      current = { implicit: false, title: node.textContent.trim() || '未命名章节', from, nodes: [] }
      sections.push(current)
    }
    current.nodes.push(node)
  })
  return sections
}

// slot 表示原序列的间隙，0 为最前，length 为最后。
export function moveToSlot(rows, from, slot) {
  if (!Number.isInteger(from) || !Number.isInteger(slot) ||
      from < 0 || from >= rows.length || slot < 0 || slot > rows.length ||
      slot === from || slot === from + 1) return null
  const result = rows.slice()
  const [row] = result.splice(from, 1)
  result.splice(slot > from ? slot - 1 : slot, 0, row)
  return result
}

export const allH1Sections = sections => sections.filter(s => !s.implicit)
export const movableSections = sections => sections.filter(s => !s.implicit && s.items.length)

export function reorderSections(editor, model, id, slot, visibleOnly = true) {
  const { state, view } = editor
  if (model.doc !== state.doc) return false
  const pool = visibleOnly ? movableSections(model.sections) : allH1Sections(model.sections)
  const moved = moveToSlot(pool, pool.findIndex(s => s.id === id), slot)
  if (!moved) return false

  // 仅替换首尾变动槽之间的范围。总览模式保留隐藏分区原槽位，正文手柄模式全量 H1 参与。
  const first = pool.findIndex((s, i) => moved[i] !== s)
  const last = pool.findLastIndex((s, i) => moved[i] !== s)
  const a = model.sections.indexOf(pool[first])
  const b = model.sections.indexOf(pool[last])
  let i = first
  const nodes = model.sections.slice(a, b + 1).flatMap(s => (!visibleOnly || s.items.length) ? moved[i++].nodes : s.nodes)
  const end = model.sections[b + 1]?.from ?? state.doc.content.size
  const tr = state.tr.replaceWith(pool[first].from, end, nodes)
  if (tr.doc.eq(state.doc)) return false
  view.dispatch(closeHistory(tr))
  return true
}
