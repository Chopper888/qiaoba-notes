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

// 返回"空段落且夹在两个列表之间"时的段落范围，否则返回 null。
function emptyParagraphBetweenLists(state) {
  if (!state.selection.empty) return null
  const { $from } = state.selection
  const para = $from.parent
  if (para.type.name !== 'paragraph' || para.content.size !== 0) return null
  const paraPos = $from.before($from.depth)
  const prev = state.doc.resolve(paraPos).nodeBefore
  const next = state.doc.resolve(paraPos + para.nodeSize).nodeAfter
  if (!isList(prev) || !isList(next)) return null
  return { start: paraPos, end: paraPos + para.nodeSize }
}

// 空段落夹在两个列表之间时，删除该空段落（合并列表），返回 true；否则返回 false。
export function deleteEmptyParagraphBetweenLists(state, dispatch) {
  const range = emptyParagraphBetweenLists(state)
  if (!range) return false
  if (dispatch) dispatch(state.tr.delete(range.start, range.end).scrollIntoView())
  return true
}

export const TabIndentList = Extension.create({
  name: 'tabIndentList',
  priority: 200,
  addKeyboardShortcuts() {
    const sink = sinkListItemCrossList('listItem')

    return {
      Tab: () => sink(this.editor.state, this.editor.view.dispatch),
      'Shift-Tab': () => liftListItem(this.editor.schema.nodes.listItem)(this.editor.state, this.editor.view.dispatch),
      Backspace: () => deleteEmptyParagraphBetweenLists(this.editor.state, this.editor.view.dispatch),
      Delete: () => deleteEmptyParagraphBetweenLists(this.editor.state, this.editor.view.dispatch),
    }
  },
})
