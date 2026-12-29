import { Extension } from '@tiptap/core'
import { sinkListItem, liftListItem } from '@tiptap/pm/schema-list'
import { TextSelection } from '@tiptap/pm/state'

const LIST_TYPES = new Set(['orderedList', 'bulletList'])
const isList = node => node && LIST_TYPES.has(node.type.name)

// 自定义 sinkListItem：当光标所在列表项是其所在 <ol>/<ul> 的首项（startIndex === 0），
// 且该列表前面隔着图片/段落等内容、后面还有上一个列表时，内置 sinkListItem 会直接返回 false。
// 这里改为：找到上一个列表的最后一项，把当前项移进去成为嵌套子列表，跨越"内容隔断"实现 Tab 缩进。
export function sinkListItemCrossList(itemType) {
  return (state, dispatch) => {
    const type = typeof itemType === 'string' ? state.schema.nodes[itemType] : itemType
    if (!type) return false
    const base = sinkListItem(type)
    const { $from, $to } = state.selection
    const range = $from.blockRange($to, node => node.childCount > 0 && node.firstChild.type === type)
    if (!range) return false
    // 非首项：走内置逻辑（同一列表内缩进）
    if (range.startIndex !== 0) {
      return base(state, dispatch)
    }

    // 仅允许同一章节的顶层列表跨段落/图片缩进，不能把子项移进祖先。
    if (range.depth !== 1 || !(state.selection instanceof TextSelection)) return false
    const list = range.parent
    const listPos = range.start - 1
    let cursor = listPos
    let previous
    while (cursor > 0) {
      const sibling = state.doc.resolve(cursor).nodeBefore
      if (isList(sibling)) { previous = sibling; break }
      if (!sibling || !['paragraph', 'image'].includes(sibling.type.name)) return false
      cursor -= sibling.nodeSize
    }
    if (!previous || previous.lastChild?.type !== type) return false
    if (!dispatch) return true

    const selected = list.content.cutByIndex(range.startIndex, range.endIndex)
    const tail = previous.lastChild.lastChild
    const append = tail?.type === list.type
    const insertPos = cursor - (append ? 3 : 2)
    const tr = state.tr
    if (range.endIndex === list.childCount) tr.delete(listPos, listPos + list.nodeSize)
    else tr.delete(range.start, range.end)
    tr.insert(insertPos, append ? selected : list.type.create(null, selected))
    const delta = insertPos + (append ? 0 : 1) - range.start
    const { anchor, head } = state.selection
    tr.setSelection(TextSelection.create(tr.doc, anchor + delta, head + delta))
    dispatch(tr.scrollIntoView())
    return true
  }
}

const isBlank = node => node?.type.name === 'paragraph' && node.content.size === 0
const isEmptyItem = item => item?.type.name === 'listItem' && item.childCount === 1 && isBlank(item.firstChild)

// 删除分隔行，不让默认的 joinBackward 把前一整组列表变为正文。
function removeGap(state, dispatch, pos) {
  const gap = state.doc.nodeAt(pos)
  if (!isBlank(gap)) return false
  const left = state.doc.resolve(pos).nodeBefore
  const right = state.doc.resolve(pos + gap.nodeSize).nodeAfter
  if (!isList(left) && !isList(right)) return false
  if (dispatch) {
    const tr = state.tr.delete(pos, pos + gap.nodeSize)
    // 同类列表紧邻时合为一个列表，确保立即编辑与重开后的层级一致。
    if (isList(left) && left.type === right?.type) tr.join(pos)
    dispatch(tr.scrollIntoView())
  }
  return true
}

export function deleteEmptyParagraphBetweenLists(state, dispatch) {
  const { empty, $from } = state.selection
  if (!empty || !isBlank($from.parent)) return false
  // 列表项的首段是编号本身，绝不能当作普通空段删除。
  if ($from.node(-1).type.name === 'listItem' && $from.index(-1) === 0) return false
  return removeGap(state, dispatch, $from.before())
}

function deleteListLine(state, dispatch, backward) {
  const { empty, $from } = state.selection
  if (!empty || $from.parent.type.name !== 'paragraph') return false
  if (backward ? $from.parentOffset !== 0 : $from.parentOffset !== $from.parent.content.size) return false
  if (deleteEmptyParagraphBetweenLists(state, dispatch)) return true
  if ($from.depth < 3 || $from.node(-1).type.name !== 'listItem') return false

  const item = $from.node(-1)
  const list = $from.node(-2)
  const index = $from.index(-2)
  const first = $from.index(-1) === 0
  const last = $from.index(-1) === item.childCount - 1
  const itemPos = $from.before(-1)
  const listPos = $from.before(-2)
  if (first && isBlank($from.parent)) {
    // 空标题下还挂着内容时，禁止默认退格把整组子项提升到外层。
    if (!isEmptyItem(item)) return true
    const only = list.childCount === 1
    const start = only ? listPos : itemPos
    const size = only ? list.nodeSize : item.nodeSize
    if (dispatch) {
      const tr = state.tr.delete(start, start + size)
      // 光标保持在同级下一项的开头，末项被删除时退到上一项末尾。
      if (!only) {
        const next = index < list.childCount - 1
        const prev = next ? null : list.child(index - 1)
        const pos = next ? start + 2 : start - prev.nodeSize + 2 + prev.firstChild.content.size
        tr.setSelection(TextSelection.create(tr.doc, pos))
      }
      dispatch(tr.scrollIntoView())
    }
    return true
  }

  // 在下一行行首退格或上一行行尾 Delete，也只移除相邻的空项。
  if (backward ? !first : !last) return false
  const neighbor = list.maybeChild(index + (backward ? -1 : 1))
  if (neighbor) {
    if (!isEmptyItem(neighbor)) return false
    const start = backward ? itemPos - neighbor.nodeSize : itemPos + item.nodeSize
    if (dispatch) dispatch(state.tr.delete(start, start + neighbor.nodeSize).scrollIntoView())
    return true
  }

  const edge = backward ? listPos : listPos + list.nodeSize
  const sibling = backward ? state.doc.resolve(edge).nodeBefore : state.doc.resolve(edge).nodeAfter
  if (!isBlank(sibling)) return false
  // 第一段即使为空也承载父级编号，不能从子项跨级删除。
  if (backward && $from.node(-3).type.name === 'listItem' && $from.index(-3) === 1) return true
  return removeGap(state, dispatch, backward ? edge - sibling.nodeSize : edge)
}

export const TabIndentList = Extension.create({
  name: 'tabIndentList',
  priority: 200,
  addKeyboardShortcuts() {
    const sink = sinkListItemCrossList('listItem')

    return {
      Tab: () => sink(this.editor.state, this.editor.view.dispatch),
      'Shift-Tab': () => liftListItem(this.editor.schema.nodes.listItem)(this.editor.state, this.editor.view.dispatch),
      Backspace: () => deleteListLine(this.editor.state, this.editor.view.dispatch, true),
      Delete: () => deleteListLine(this.editor.state, this.editor.view.dispatch, false),
    }
  },
})
