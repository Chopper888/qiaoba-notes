import { ref, shallowRef, computed, nextTick, onBeforeUnmount, onMounted } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { NoteReference, bracketPair, validId, referencesNote, insertReference } from './noteLinks'

export function useNoteLinks(props, getEditor) {
  const notes = shallowRef([])
  const backlinks = shallowRef([])
  const expanded = ref(false)
  const ready = ref(false)
  const busy = ref(false)
  const dialog = shallowRef(null)
  const menu = shallowRef(null)
  const message = ref('')
  const error = ref('')
  const byId = computed(() => new Map(notes.value.map(n => [n.id, n])))
  let generation = 0, stop, timer, notice, disposed = false

  function notify(text) {
    message.value = text
    clearTimeout(notice)
    notice = setTimeout(() => { message.value = '' }, 3600)
  }
  async function refresh() {
    const version = ++generation
    try {
      const list = await invoke('list_notes', { referencesFor: props.noteId })
      if (version !== generation || disposed) return
      const incoming = []
      const catalog = list.map(({ candidate, ...n }) => {
        if (candidate && n.id !== props.noteId && referencesNote(candidate, props.noteId)) incoming.push(n)
        return n
      })
      backlinks.value = incoming
      notes.value = catalog
      ready.value = true
    } catch {
      if (version === generation) notify('读取关联列表失败，请重新打开搜索')
    }
  }
  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(refresh, 100)
  }
  onMounted(async () => {
    window.addEventListener('focus', schedule)
    window.addEventListener('keydown', escapeMenu)
    const off = await listen('note-links-changed', schedule)
    if (disposed) { off(); return }
    stop = off
    refresh()
  })
  onBeforeUnmount(() => {
    disposed = true
    stop?.()
    clearTimeout(timer)
    clearTimeout(notice)
    clearTimeout(bracketTimer)
    window.removeEventListener('focus', schedule)
    window.removeEventListener('keydown', escapeMenu)
  })
  async function open(id) {
    menu.value = null
    if (!validId(id)) return
    if (!byId.value.has(id)) await refresh()
    const target = byId.value.get(id)
    if (!target || target.error) return notify('便笺已删除或暂时无法读取，右键可更换关联')
    try { await invoke('open_note_window', { id }) }
    catch { notify('未能打开便笺，请检查关联'); refresh() }
  }

  function escapeMenu(e) {
    if (e.key === 'Escape') menu.value = null
  }
  const extension = NoteReference.configure({
    lookup: id => ready.value ? byId.value.get(id) ?? null : undefined,
    open,
    menu: (e, pos, node) => {
      if (typeof pos !== 'number') return
      menu.value = {
        from: pos, to: pos + node.nodeSize, node,
        left: Math.max(4, Math.min(e.clientX, innerWidth - 146)),
        top: Math.max(4, Math.min(e.clientY, innerHeight - 120)),
      }
    },
  })

  function showPicker(range = null, query = '') {
    const ed = getEditor()
    if (!ed || dialog.value || busy.value) return
    const { $from, to } = ed.state.selection
    if ($from.parent.type.spec.code || !$from.parent.inlineContent) return notify('请先把光标放在正文里')
    const target = range ?? { from: to, to }
    menu.value = null
    error.value = ''
    dialog.value = { ...target, doc: ed.state.doc, query }
    refresh()
  }

  // 只在刚输入双括号时触发，不在载入、撤销或代码块中弹窗。
  function handleTextInput(view, from, to, text) {
    if (view.composing || from !== to || dialog.value || busy.value) return false
    const { $from } = view.state.selection
    if (!$from.parent.inlineContent || $from.parent.type.spec.code || $from.marks().some(m => m.type.name === 'code')) return false
    let start = from, query
    if (text.startsWith('[[')) query = text.slice(2)
    else if (text === '[' && $from.nodeBefore?.isText && $from.nodeBefore.text.endsWith('[')) {
      query = ''
      start--
    } else return false
    if (start < from) getEditor().commands.deleteRange({ from: start, to })
    showPicker({ from: start, to: start }, query)
    return true
  }
  // 输入法可能先提交成对括号，再单独移动光标。按最终的选区判断。
  let bracketTimer
  function checkInput(view) {
    clearTimeout(bracketTimer)
    function check() {
      const ed = getEditor()
      if (disposed || !ed || ed.isDestroyed || dialog.value || busy.value) return
      if (view.composing) { bracketTimer = setTimeout(check, 40); return }
      const pair = bracketPair(view.state)
      if (!pair) return
      ed.commands.deleteRange(pair)
      showPicker({ from: pair.from, to: pair.from })
    }
    bracketTimer = setTimeout(check, 45)
    return false
  }
  function cancel() {
    if (busy.value) return
    dialog.value = null
    nextTick(() => getEditor()?.commands.focus())
  }
  async function choose({ target, title }) {
    const range = dialog.value
    if (!range || busy.value) return
    const ed = getEditor()
    if (!range.doc.eq(ed.state.doc)) {
      error.value = '正文已变化，请关闭后重新选择插入位置'
      return
    }
    busy.value = true
    error.value = ''
    let created = false
    try {
      if (!target) {
        const name = title.trim()
        if (!name) { error.value = '请输入便笺标题'; return }
        const id = await invoke('create_note', { title: name })
        target = { title: name, id, preview: '' }
        created = true
        notes.value = [target, ...notes.value.filter(n => n.id !== id)]
      }
      if (disposed) return
      if (!range.doc.eq(ed.state.doc) || !insertReference(ed, range.from, range.to, target)) {
        error.value = created ? '便笺已新建，请关掉面板后重新关联' : '请重新选择插入位置'
        return
      }
      dialog.value = null
      if (!created) nextTick(() => ed.commands.focus())
      if (await props.saveSource() && created) await open(target.id)
    } catch {
      if (dialog.value) error.value = '未能完成关联，请重试'
      else notify('保存未完成，请检查便笺')
    } finally { busy.value = false }
  }
  async function unlink() {
    const { node, from, to } = menu.value
    menu.value = null
    const ed = getEditor()
    if (!ed.state.doc.nodeAt(from)?.eq(node)) return
    const label = byId.value.get(node.attrs.id)?.title || node.attrs.label
    ed.view.dispatch(ed.state.tr.insertText(label, from, to))
    ed.commands.focus()
    await props.saveSource()
  }

  return { extension, notes, backlinks, expanded, ready, busy, dialog, menu, message, error,
    open, showPicker, handleTextInput, checkInput, cancel, choose, unlink }
}
