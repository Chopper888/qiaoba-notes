import { Mark } from '@tiptap/core'

export const StatusMark = Mark.create({
  name: 'status',
  keepOnSplit: false,
  addAttributes() {
    return { type: { default: null, parseHTML: el => el.getAttribute('data-status') } }
  },
  parseHTML() {
    return [{ tag: 'span[data-status]' }]
  },
  renderHTML({ mark }) {
    const type = mark.attrs.type
    return ['span', { 'data-status': type, class: 'status-mark status-' + type }, 0]
  },
})

// 只在同一文本块内合并，行内格式变化不切断任务。
export function statusRuns(block, start) {
  const runs = []
  let run
  block.forEach((node, offset) => {
    const type = node.marks.find(m => m.type.name === 'status')?.attrs.type
    if (node.type.name === 'hardBreak' || !['ing', 'todo', 'done', 'remark'].includes(type)) {
      run = null
      return
    }
    const from = start + offset
    if (run?.type !== type) {
      run = { type, from, text: '' }
      runs.push(run)
    }
    run.text += node.text ?? node.attrs.label ?? ''
    run.to = from + node.nodeSize
  })
  return runs
}
