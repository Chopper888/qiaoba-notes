import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'

// ── 有序列表全量重算编号 ──────────────────────────────────────────────────────
// 按当前层级分别计数：
//   - 非空正文、无序列表和图片不打断编号
//   - 空段落和 H1/H2/H3 重置本层编号，不改变外层列表
//   - 文档任何结构变化后（增删改/撤销/粘贴）立即全量重推，不做局部修补
//   - 递归处理嵌套层级：每个 <li> 内部独立维护自己的计数上下文
export const ContinuousOrderedList = Extension.create({
  name: 'continuousOrderedList',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some(tr => tr.docChanged)) return null
          const { schema, doc } = newState
          const olType = schema.nodes.orderedList
          const blType = schema.nodes.bulletList
          const hType  = schema.nodes.heading
          if (!olType) return null

          const tr = newState.tr
          let changed = false

          // contentStart：parent 节点内容区域的绝对起始位置
          // （doc 无开始 token 所以传 0；其他节点传 nodePos+1）
          function processLevel(parent, contentStart) {
            let prevOlEnd = -1  // -1 = 当前层级尚未出现有序列表

            parent.forEach((node, offset) => {
              const nodePos = contentStart + offset

              if (node.type === olType) {
                // 全量推导：前面有 ol 则延续，否则从 1 开始
                const thisStart = prevOlEnd >= 0 ? prevOlEnd + 1 : 1
                if ((node.attrs.start || 1) !== thisStart) {
                  tr.setNodeMarkup(nodePos, null, { ...node.attrs, start: thisStart })
                  changed = true
                }
                // 用 thisStart（期望值）而非旧属性值更新 prevOlEnd，避免累积误差
                prevOlEnd = thisStart + node.childCount - 1
                // 递归处理每个 <li> 内部的嵌套有序列表
                node.forEach((li, liOffset) => {
                  processLevel(li, nodePos + 1 + liOffset + 1)
                })

              } else if (node.type === hType || (node.type === schema.nodes.paragraph && node.content.size === 0)) {
                prevOlEnd = -1

              } else if (blType && node.type === blType) {
                // 无序列表不参与本层计数
                // 但要递归进去，处理 <li> 内可能存在的嵌套有序列表
                node.forEach((li, liOffset) => {
                  processLevel(li, nodePos + 1 + liOffset + 1)
                })

              }
              // 段落、图片等其他节点：同样不重置 prevOlEnd，直接跳过
            })
          }

          processLevel(doc, 0)
          return changed ? tr : null
        },
      }),
    ]
  },
})
