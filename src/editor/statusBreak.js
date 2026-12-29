import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { closeHistory } from '@tiptap/pm/history'
import { statusRuns } from './statusMark'

function finishBreak(state, tr) {
  const { $from, to } = state.selection
  const status = state.schema.marks.status
  if (!status || !$from.parent.isTextblock) return
  const run = statusRuns($from.parent, $from.start())
    .find(r => r.from < $from.pos && to <= r.to)
  if (!run && !status.isInSet(state.storedMarks || [])) return

  // 使用原命令的映射，兼容列表拆项（多层）和 hardBreak（一个字符）。
  const start = tr.mapping.map(to, 1)
  const $start = tr.doc.resolve(start)
  if (start <= $from.pos || ($start.parentOffset && $start.nodeBefore?.type.name !== 'hardBreak')) return
  closeHistory(tr)
  const marks = tr.storedMarks ?? $start.marks()
  if (run && to < run.to) tr.removeMark(start, tr.mapping.map(run.to, -1), status)
  tr.setStoredMarks(marks.filter(m => m.type !== status))
}

// 只观察按键，让 StarterKit 自行选择命令；在原事务提交前补齐清理步骤。
export const StatusBreak = Extension.create({
  name: 'statusBreak',
  priority: 1100,
  addStorage: () => ({ pending: null }),
  addProseMirrorPlugins() {
    const storage = this.storage
    const composing = (view, e) => e.isComposing || view.composing || e.keyCode === 229
    return [new Plugin({
      props: {
        // DOM 层跳过编辑器快捷键，不 preventDefault，交给输入法确认。
        handleDOMEvents: { keydown: (view, e) => e.key === 'Enter' && composing(view, e) },
        handleKeyDown(view, e) {
          if (e.key !== 'Enter') return false
          if (composing(view, e)) return true
          const state = view.state
          storage.pending = state
          queueMicrotask(() => { if (storage.pending === state) storage.pending = null })
          return false
        },
      },
    })]
  },
  dispatchTransaction({ transaction, next }) {
    const state = this.storage.pending
    if (state && transaction.docChanged) {
      this.storage.pending = null
      if (transaction.before === state.doc) finishBreak(state, transaction)
    }
    next(transaction)
  },
})
