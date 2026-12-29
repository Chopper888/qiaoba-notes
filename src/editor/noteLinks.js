import { Node } from '@tiptap/core'
import { watchEffect } from 'vue'
import { marked } from 'marked'

export const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
export function linkTarget(href) {
  if (!href?.startsWith('qbnote:')) return null
  const id = href.slice(7)
  return validId(id) ? id : null
}

export function referencesNote(markdown, id) {
  if (!markdown || !validId(id)) return false
  let found = false
  marked.walkTokens(marked.lexer(markdown), token => {
    if (token.type === 'link' && linkTarget(token.href) === id) found = true
  })
  return found
}

// 将标题里的 Markdown/HTML 标点编码，避免标题被当成格式或链接地址的一部分。
export function linkMarkdown(id, title) {
  if (!validId(id)) return ''
  const label = (title || '无标题').replace(/[\r\n]+/g, ' ')
    .replace(/[\\[\]<>*_~&!|$@#\x60]/g, c => '&#' + c.charCodeAt(0) + ';')
  return '[' + label + '](qbnote:' + id + ')'
}

export function searchNotes(notes, query, currentId) {
  const q = query.trim().toLowerCase()
  return notes.filter(n => !n.error && n.id !== currentId && validId(n.id) &&
    (n.title.toLowerCase().includes(q) || n.preview.toLowerCase().includes(q)))
    .sort((a,b) => Number(b.title.toLowerCase().includes(q)) - Number(a.title.toLowerCase().includes(q)))
}

// 引用是不可分割的行内节点。显示标题跟随目标更新，无需回写来源便笺。
export const NoteReference = Node.create({
  name: 'noteReference',
  inline: true,
  group: 'inline',
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      id: { default: null, parseHTML: el => el.dataset.qbNote },
      label: { default: '无标题', parseHTML: el => el.textContent || '无标题' },
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-qb-note]', getAttrs: el => validId(el.dataset.qbNote) ? {} : false }]
  },
  renderHTML({ node }) {
    return ['span', { 'data-qb-note': node.attrs.id }, node.attrs.label]
  },
  renderText({ node }) { return node.attrs.label },
  addNodeView() {
    const actions = this.options
    return ({ node, getPos }) => {
      const { id, label } = node.attrs
      const dom = document.createElement('span')
      dom.contentEditable = 'false'
      dom.className = 'note-reference'
      dom.setAttribute('role', 'link')
      dom.tabIndex = 0
      const stop = watchEffect(() => {
        const target = actions.lookup(id)
        const missing = target === null || target?.error === true
        dom.classList.toggle('unavailable', missing)
        dom.textContent = (target?.title || label) + (missing ? '（已失效）' : '')
        dom.title = missing ? '找不到便笺，右键可更换或取消关联' : '点击打开便笺，右键管理关联'
      })
      const open = event => {
        event.preventDefault()
        event.stopPropagation()
        actions.open(id)
      }
      dom.onmousedown = event => event.preventDefault()
      dom.onclick = open
      dom.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') open(e) }
      dom.oncontextmenu = e => {
        e.preventDefault()
        e.stopPropagation()
        actions.menu(e, getPos(), node)
      }
      return {
        dom, destroy: stop, ignoreMutation: () => true,
        stopEvent: e => ['mousedown', 'click', 'contextmenu', 'keydown'].includes(e.type),
      }
    }
  },
})

export function insertReference(editor, from, to, target) {
  if (!validId(target?.id)) return false
  const { state } = editor
  const start = state.doc.resolve(from)
  if (!start.sameParent(state.doc.resolve(to)) || !start.parent.inlineContent || start.parent.type.spec.code) return false
  const ref = state.schema.nodes.noteReference.create({ id: target.id, label: target.title || '无标题' })
  const tr = state.tr.replaceWith(from, to, ref)
  editor.view.dispatch(tr)
  editor.commands.setTextSelection(from + ref.nodeSize)
  return true
}

// 微软拼音等输入法会在光标右侧自动补上两个右括号。
export function bracketPair(state) {
  const { $from, empty } = state.selection
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code ||
      $from.marks().some(m => m.type.name === 'code')) return null
  const left = $from.nodeBefore?.text ?? ''
  const right = $from.nodeAfter?.text ?? ''
  for (const [open, close] of [['[[', ']]'], ['【【', '】】']]) {
    const start = left.lastIndexOf(open)
    if (start < 0) continue
    const tail = left.slice(start + 2)
    if (tail !== '' && tail !== close && tail !== close[0]) continue
    const paired = (tail + right).startsWith(close)
    if (tail && !paired) continue
    const from = $from.pos - 2 - tail.length
    return { from, to: from + (paired ? 4 : 2) }
  }
  return null
}
