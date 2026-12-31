<script setup>
import { computed, onMounted, onBeforeUnmount, nextTick, ref, shallowRef, triggerRef, watch } from 'vue'
import { useEditor, EditorContent } from '@tiptap/vue-3'
import Placeholder from '@tiptap/extension-placeholder'
import { Extension } from '@tiptap/core'
import { TextSelection, AllSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { editorExtensions } from '../editor/editorExtensions'
import { fromMarkdown, toMarkdown } from '../editor/markdown.js'
import { openUrl } from '@tauri-apps/plugin-opener'

import { createOverviewSession, overviewDisplay, pruneCollapsed, sectionAction } from '../editor/todoOverview'
import { allH1Sections, reorderSections } from '../editor/sectionReorder'
import { dropSlot, startDrag } from '../editor/overviewDrag'
import { bubblePosition } from '../editor/bubblePosition'
import NotePicker from './NotePicker.vue'
import { useNoteLinks } from '../editor/useNoteLinks'
const props = defineProps({ initialContent: String, noteId: String, saveSource: Function, progressMode: Boolean })
const { extension, notes, backlinks, expanded, ready, busy, dialog, menu, message, error: linkError,
  open: openNote, showPicker, handleTextInput, checkInput, cancel, choose, unlink } = useNoteLinks(props, () => editor.value)
const emit = defineEmits(['change', 'toggle-progress-mode'])

// ── Ctrl+A 渐进式全选（仿飞书） ──────────────────────────────────────────────
// 第一次：选中光标所在块（当前行/列表项的文字范围）
// 第二次（已选中当前块）：全选整个文档
// 全选状态再按：保持不变
const ProgressiveSelectAll = Extension.create({
  name: 'progressiveSelectAll',
  addKeyboardShortcuts() {
    return {
      'Mod-a': () => {
        const { state, view } = this.editor
        const { selection, doc } = state
        const { $from } = selection

        if (selection instanceof AllSelection) return true

        const from = $from.start()
        const to   = $from.end()
        const isBlockSelected = selection.from === from && selection.to === to

        if (isBlockSelected) {
          view.dispatch(state.tr.setSelection(new AllSelection(doc)))
        } else {
          view.dispatch(state.tr.setSelection(TextSelection.create(doc, from, to)))
        }
        return true
      },
    }
  },
})

// 总览的节点对象只供当前窗口使用，不交给 Vue 深度代理。
const session = createOverviewSession()
const overview = shallowRef(null)
const display = computed(() => overviewDisplay(overview.value, props.progressMode))
const overviewPanel = ref(null)
const collapsedSections = ref(new Set())
const icons = { ing: '🟢', todo: '🟡', done: '✅', remark: '💬' }
const insertion = ref(null)
let cancelDrag
let scrollEl
let resizeObserver

watch(() => props.progressMode, async () => {
  cancelDrag?.()
  await nextTick()
  if (overviewPanel.value) overviewPanel.value.scrollTop = 0
  updateDragZones()
})

function isExpanded(sec) {
  return sec.items.length > 0 && !collapsedSections.value.has(sec.id)
}

function clickSection(sec) {
  const action = sectionAction(sec)
  if (action === 'jump') return jumpToSection(sec)
  if (action !== 'toggle') return
  const collapsed = collapsedSections.value
  if (collapsed.has(sec.id)) collapsed.delete(sec.id)
  else collapsed.add(sec.id)
  nextTick(updateDragZones)
}

let headingHighlight = null
let highlightTimer

function jumpToSection(sec) {
  const view = editor.value?.view
  if (!view || overview.value?.doc !== view.state.doc || !scrollEl) return
  const heading = view.nodeDOM(sec.from)
  if (heading?.nodeName !== 'H1') return

  // ProseMirror 会还原直接写入 H1 的 class。用节点装饰刷新视图，不派发编辑事务。
  const { doc } = view.state
  function clear() {
    headingHighlight = null
    if (!view.isDestroyed && view.state.doc === doc) view.updateState(view.state)
  }
  clearTimeout(highlightTimer)
  if (headingHighlight) clear()
  // 读布局分开两次样式变化，连续点击同一标题也能重新播放动画。
  scrollToElement(heading)
  const decoration = Decoration.node(sec.from, sec.from + sec.nodes[0].nodeSize, { class: 'todo-jump-highlight' })
  headingHighlight = { doc, decorations: DecorationSet.create(doc, [decoration]) }
  view.updateState(view.state)
  highlightTimer = setTimeout(clear, 1200)
}

function jumpToItem(item) {
  const view = editor.value?.view
  if (!view || overview.value?.doc !== view.state.doc || !scrollEl) return
  const spans = new Set()
  view.state.doc.nodesBetween(item.from, item.to, (node, pos) => {
    if (!node.isInline) return
    const dom = view.nodeDOM(pos)
    const span = (dom?.nodeType === 1 ? dom : dom?.parentElement)?.closest('[data-status]')
    if (span) spans.add(span)
  })
  const first = spans.values().next().value
  if (!first) return
  scrollToElement(first)
  for (const span of spans) {
    span.classList.add('todo-jump-highlight')
    setTimeout(() => span.classList.remove('todo-jump-highlight'), 1200)
  }
}

function scrollToElement(element) {
  const rect = element.getBoundingClientRect()
  const container = scrollEl.getBoundingClientRect()
  scrollEl.scrollTo({
    top: scrollEl.scrollTop + rect.top - container.top - (container.height - rect.height) / 2,
    behavior: 'smooth',
  })
}

function dragOverview(e, section, item) {
  if (!item && section.implicit) return
  const model = overview.value
  const mode = props.progressMode
  const panel = e.currentTarget.closest('.todo-overview')
  const container = item ? e.currentTarget.closest('.todo-items') : panel
  const rows = Array.from(container.querySelectorAll(item ? '.todo-row' : '.todo-section.movable'))
  const source = e.currentTarget.parentElement
  const from = rows.indexOf(source)
  let slot = -1
  cancelDrag?.()
  cancelDrag = startDrag(e, {
    scrollPanel: panel,
    preview({ clientX, clientY }) {
      const bounds = container.getBoundingClientRect()
      const clip = panel.getBoundingClientRect()
      const rects = rows.map(row => row.getBoundingClientRect())
      slot = dropSlot(rects, {
        top: Math.max(bounds.top, clip.top, item ? bounds.top : rects[0].top),
        bottom: Math.min(bounds.bottom, clip.bottom),
        left: bounds.left, right: bounds.right,
      }, clientX, clientY)
      insertion.value = slot < 0 || slot === from || slot === from + 1 ? null : {
        id: rows[Math.min(slot, rows.length - 1)].dataset.id,
        after: slot === rows.length,
      }
    },
    finish() {
      if (!insertion.value || overview.value !== model || props.progressMode !== mode) return
      if (item) {
        if (session.moveItem(section, item.id, slot)) triggerRef(overview)
      } else {
        reorderSections(editor.value, model, section.id, slot, !mode)
      }
    },
    reset() { insertion.value = null; cancelDrag = null },
  })
}

function lineClass(id) {
  if (insertion.value?.id === String(id)) return insertion.value.after ? 'insert-after' : 'insert-before'
}

// 正文手柄允许拖动全部 H1（含无待办章节）；总览拖动仅操作可见章节并固定隐藏槽位。
const dragZones = ref([])
const hoveredZoneIdx = ref(-1)
const sectionFade = ref(null)
const insertTop = ref(null)
let h1HoverCleanups = []
function updateDragZones() {
  if (!overview.value || !scrollEl || !editorWrapRef.value) return
  const wrap = editorWrapRef.value.getBoundingClientRect()
  const clip = scrollEl.getBoundingClientRect()
  const zones = []
  h1HoverCleanups.forEach(fn => fn())
  h1HoverCleanups = []
  allH1Sections(overview.value.sections).forEach((section, i) => {
    const h1 = editor.value.view.nodeDOM(section.from)
    if (!h1) return
    const r = h1.getBoundingClientRect()
    if (r.top < clip.top || r.top >= clip.bottom) return
    zones.push({ id: section.id, index: i, top: r.top - wrap.top + 'px',
      left: r.left - wrap.left - 22 + 'px', height: Math.min(r.bottom, clip.bottom) - r.top + 'px' })
    const enter = () => { hoveredZoneIdx.value = i }
    const leave = () => { hoveredZoneIdx.value = -1 }
    h1.addEventListener('mouseenter', enter)
    h1.addEventListener('mouseleave', leave)
    h1HoverCleanups.push(() => {
      h1.removeEventListener('mouseenter', enter)
      h1.removeEventListener('mouseleave', leave)
    })
  })
  dragZones.value = zones
}

function startSectionDrag(e, from) {
  const model = overview.value
  const mode = props.progressMode
  const sections = allH1Sections(model.sections)
  const section = sections[from]
  if (!section) return
  const capsule = document.createElement('div')
  capsule.className = 'drag-capsule'
  capsule.textContent = section.title
  let slot = -1
  cancelDrag?.()
  cancelDrag = startDrag(e, {
    preview({ clientX, clientY }) {
      const bounds = scrollEl.getBoundingClientRect()
      const top = editorWrapRef.value.getBoundingClientRect().top
      const rect = s => editor.value.view.nodeDOM(s.from).getBoundingClientRect()
      const rows = sections.map(rect)
      const next = model.sections[model.sections.indexOf(section) + 1]
      const y = Math.max(bounds.top, rows[from].top)
      const bottom = next ? Math.min(rect(next).top, bounds.bottom) : bounds.bottom
      sectionFade.value = { top: y - top + 'px', height: Math.max(0, bottom - y) + 'px' }
      if (!capsule.isConnected) document.body.appendChild(capsule)
      capsule.style.left = clientX + 14 + 'px'
      capsule.style.top = clientY - 14 + 'px'
      slot = dropSlot(rows, bounds, clientX, clientY)
      insertTop.value = slot < 0 || slot === from || slot === from + 1 ? null
        : Math.min(bounds.bottom, rows[slot]?.top ?? bounds.bottom) - top + 'px'
    },
    finish() {
      if (overview.value !== model || props.progressMode !== mode) return
      if (insertTop.value) reorderSections(editor.value, model, section.id, slot, false)
    },
    reset() {
      capsule.remove()
      sectionFade.value = insertTop.value = null
      cancelDrag = null
    },
  })
}

const bubbleVisible = ref(false)
const bubbleStyle = ref({})
const bubbleRef = ref(null)
const editorWrapRef = ref(null)

function updateBubble(ed) {
  bubbleVisible.value = !ed.state.selection.empty
  if (!bubbleVisible.value) return
  nextTick(() => {
    if (!bubbleVisible.value || !bubbleRef.value || ed.isDestroyed) return
    const { from, to } = ed.state.selection
    bubbleStyle.value = bubblePosition(editorWrapRef.value.getBoundingClientRect(),
      bubbleRef.value.getBoundingClientRect(), ed.view.coordsAtPos(from), ed.view.coordsAtPos(to))
  })
}

// ── 图片插入（工具栏/拖拽/粘贴共用，插入前自动压缩） ─────────────────────────
const MAX_IMAGE_EDGE = 1920        // 最大边长阈值（px），超过则等比缩放
const MAX_IMAGE_BYTES = 500 * 1024 // 压缩目标文件大小（500KB）

function fileToDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise(resolve => canvas.toBlob(resolve, mime, quality))
}

// 用 Canvas 把图片压缩成 base64 data URL；已经够小的图片直接返回原图，避免质量损失
async function compressImageFile(file) {
  if (!file || !file.type.startsWith('image/')) return null
  try {
    const bitmap = await createImageBitmap(file)
    const width = bitmap.width
    const height = bitmap.height
    const maxEdge = Math.max(width, height)

    // 尺寸与体积都未超阈值：直接插入原图
    if (maxEdge <= MAX_IMAGE_EDGE && file.size <= MAX_IMAGE_BYTES) {
      bitmap.close()
      return await fileToDataURL(file)
    }

    const scale = Math.min(1, MAX_IMAGE_EDGE / maxEdge)
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close()
      return await fileToDataURL(file)
    }
    ctx.drawImage(bitmap, 0, 0, w, h)
    bitmap.close()

    // 保留透明通道：png/gif/webp 用 webp，jpeg 等照片用 jpeg
    const mime = (file.type === 'image/png' || file.type === 'image/gif' || file.type === 'image/webp')
      ? 'image/webp'
      : 'image/jpeg'

    let blob = null
    for (const q of [0.9, 0.8, 0.7, 0.6, 0.5]) {
      const candidate = await canvasToBlob(canvas, mime, q)
      if (!candidate) continue
      blob = candidate
      if (candidate.size <= MAX_IMAGE_BYTES) break
    }
    if (!blob) return await fileToDataURL(file)
    return await blobToDataURL(blob)
  } catch (e) {
    console.warn('[image] 压缩失败，回退原图', e)
    return await fileToDataURL(file)
  }
}

async function insertImageFile(file) {
  const src = await compressImageFile(file)
  if (src) editor.value?.chain().focus().setImage({ src }).run()
}

function handleDrop(view, event) {
  const files = event.dataTransfer?.files
  if (!files || files.length === 0) return false
  const images = Array.from(files).filter(f => f.type.startsWith('image/'))
  if (images.length === 0) return false
  event.preventDefault()
  const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
  images.forEach(async file => {
    const src = await compressImageFile(file)
    if (!src) return
    if (pos != null) {
      editor.value?.chain().insertContentAt(pos, { type: 'image', attrs: { src } }).run()
    } else {
      editor.value?.chain().focus().setImage({ src }).run()
    }
  })
  return true
}

function handlePaste(view, event) {
  const pasted = event.clipboardData?.getData('text/plain')
  const { from, to } = view.state.selection
  if (pasted === '[[' && handleTextInput(view, from, to, pasted)) {
    event.preventDefault()
    return true
  }
  const items = event.clipboardData?.items
  if (!items) return false
  const files = []
  for (const item of items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile()
      if (file) files.push(file)
    }
  }
  if (files.length === 0) return false
  event.preventDefault()
  files.forEach(file => insertImageFile(file))
  return true
}

// ── 编辑器 ───────────────────────────────────────────────────────────────────
const editor = useEditor({
  extensions: [
    ...editorExtensions(),
    Placeholder.configure({ placeholder: '开始记录...\n\n# 标题   - 列表   1. 有序列表' }),
    extension,
    ProgressiveSelectAll,
  ],
  content: '',
  editorProps: {
    decorations: state => headingHighlight?.doc === state.doc ? headingHighlight.decorations : null,
    handleTextInput,
    handleDOMEvents: {
      input: checkInput,
      compositionend: checkInput,
      keyup: (view, event) => event.code === 'BracketLeft' ? checkInput(view) : false,
    },
    handleDrop,
    handlePaste,
  },
  onTransaction({ editor, transaction, appendedTransactions }) {
    const transactions = [transaction, ...appendedTransactions]
    if (!transactions.some(tr => tr.docChanged)) return
    cancelDrag?.()
    overview.value = session.read(editor.state.doc, transactions)
    collapsedSections.value = pruneCollapsed(collapsedSections.value, overview.value.sections)
    nextTick(updateDragZones)
  },
  onUpdate({ editor }) {
    emit('change', toMarkdown(editor.getHTML()))
  },
  onSelectionUpdate({ editor }) {
    updateBubble(editor)
  },
  onBlur() {
    // 延迟隐藏，给气泡按钮的 mousedown 留出时间
    setTimeout(() => { bubbleVisible.value = false }, 150)
  },
  onFocus({ editor }) {
    updateBubble(editor)
  },
})

onMounted(async () => {
  await nextTick()
  if (!editor.value) return
  const initMd = props.initialContent || ''
  editor.value.chain().setContent(fromMarkdown(initMd), { emitUpdate: false })
    .setMeta('addToHistory', false).run()
  await nextTick()
  scrollEl = editorWrapRef.value?.querySelector('.editor-content')
  updateDragZones()
  resizeObserver = new ResizeObserver(() => {
    updateDragZones()
    if (bubbleVisible.value) updateBubble(editor.value)
  })
  resizeObserver.observe(scrollEl)
  scrollEl?.addEventListener('scroll', updateDragZones)
})

// ── 状态标记操作 ─────────────────────────────────────────────────────────────
function applyStatus(type) {
  if (!editor.value) return
  const isActive = editor.value.isActive('status', { type })
  if (isActive) {
    editor.value.chain().focus().unsetMark('status').run()
  } else {
    editor.value.chain().focus().unsetMark('status').setMark('status', { type }).run()
  }
}
function clearStatus() {
  editor.value?.chain().focus().unsetMark('status').run()
}

// ── 链接点击 → 默认浏览器 ────────────────────────────────────────────────────
function handleEditorClick(e) {
  const a = e.target.closest('a')
  if (a?.href) {
    e.preventDefault()
    if (a.protocol !== 'qbnote:') openUrl(a.href)
  }
}

// ── 工具栏 ───────────────────────────────────────────────────────────────────
function bold()      { editor.value?.chain().focus().toggleBold().run() }
function italic()    { editor.value?.chain().focus().toggleItalic().run() }
function underline() { editor.value?.chain().focus().toggleUnderline().run() }
function strike()    { editor.value?.chain().focus().toggleStrike().run() }

function insertLink() {
  const prev = editor.value?.getAttributes('link').href || ''
  const url = window.prompt('输入链接地址：', prev)
  if (url === null) return
  url === ''
    ? editor.value?.chain().focus().unsetLink().run()
    : editor.value?.chain().focus().setLink({ href: url, target: '_blank' }).run()
}

function insertImage() {
  const input = document.createElement('input')
  input.type = 'file'; input.accept = 'image/*'
  input.onchange = e => insertImageFile(e.target.files[0])
  input.click()
}

onBeforeUnmount(() => {
  cancelDrag?.()
  clearTimeout(highlightTimer)
  resizeObserver?.disconnect()
  scrollEl?.removeEventListener('scroll', updateDragZones)
  h1HoverCleanups.forEach(fn => fn())
  editor.value?.destroy()
})
</script>

<template>
  <div class="editor-wrap" ref="editorWrapRef">
    <!-- 气泡菜单：选中文字后浮现 -->
    <div
      v-show="bubbleVisible"
      ref="bubbleRef"
      class="bubble-menu"
      :style="bubbleStyle"
    >
      <button
        class="bubble-btn"
        :class="{ active: editor?.isActive('status', { type: 'ing' }) }"
        @mousedown.prevent="applyStatus('ing')"
        title="进行中"
      >🟢 进行中</button>
      <button
        class="bubble-btn"
        :class="{ active: editor?.isActive('status', { type: 'todo' }) }"
        @mousedown.prevent="applyStatus('todo')"
        title="待处理"
      >🟡 待处理</button>
      <button
        class="bubble-btn"
        :class="{ active: editor?.isActive('status', { type: 'done' }) }"
        @mousedown.prevent="applyStatus('done')"
        title="已解决"
      ><span class="bubble-done-icon">✅</span> 已解决</button>
      <button
        class="bubble-btn"
        :class="{ active: editor?.isActive('status', { type: 'remark' }) }"
        @mousedown.prevent="applyStatus('remark')"
        title="备注"
      >💬 备注</button>
      <div class="bubble-sep"></div>
      <button
        class="bubble-btn clear"
        @mousedown.prevent="clearStatus"
        title="清除标记"
      >✕</button>
    </div>

    <!-- 工具栏 -->
    <div class="toolbar">
      <button class="tool-btn" :class="{ active: editor?.isActive('bold') }"
        @mousedown.prevent="bold" title="加粗 (Ctrl+B)"><b>B</b></button>
      <button class="tool-btn" :class="{ active: editor?.isActive('italic') }"
        @mousedown.prevent="italic" title="斜体 (Ctrl+I)"><i>I</i></button>
      <button class="tool-btn" :class="{ active: editor?.isActive('underline') }"
        @mousedown.prevent="underline" title="下划线 (Ctrl+U)"><u>U</u></button>
      <button class="tool-btn" :class="{ active: editor?.isActive('strike') }"
        @mousedown.prevent="strike" title="删除线"><s>S</s></button>
      <div class="tool-sep"></div>
      <button class="tool-btn" :class="{ active: editor?.isActive('link') }"
        @mousedown.prevent="insertLink" title="插入链接">🔗</button>
      <button type="button" class="tool-btn link-note" @mousedown.prevent @click="showPicker()"
        title="关联便笺（输入 [[ 快速搜索）" aria-label="关联便笺">
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M10 3H3v14h12v-6M12 3h5v5M17 3l-8 8M6 14h5" />
        </svg>
      </button>
      <button class="tool-btn" @mousedown.prevent="insertImage" title="插入图片">🖼</button>
      <button type="button" class="mode-toggle" aria-label="进度表模式"
        :aria-pressed="props.progressMode"
        :title="props.progressMode ? '切换到普通模式，只显示有待办或备注的章节' : '切换到进度表模式，显示全部一级标题'"
        @mousedown.prevent @click="emit('toggle-progress-mode')">
        <span>{{ props.progressMode ? '进度表' : '普通' }}</span>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none"
          stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path v-if="props.progressMode" d="M1.5 4 3 5.5 5.5 2.5M1.5 11 3 12.5 5.5 9.5M8 4h6M8 11h6"/>
          <path v-else d="M2 3h12M2 8h12M2 13h8"/>
        </svg>
      </button>
    </div>

    <div v-if="display" ref="overviewPanel" class="todo-overview">
      <template v-if="display.sections.length">
        <div v-for="sec in display.sections" :key="sec.id" class="todo-section"
          :class="[{ movable: !sec.implicit }, lineClass(sec.id)]" :data-id="sec.id">
          <div class="todo-section-header" @mousedown.left.prevent="dragOverview($event, sec)"
            @click="clickSection(sec)">
            <span class="todo-section-title">{{ sec.title }}</span>
            <span v-if="sec.pending > 0" class="todo-badge">{{ sec.pending }}</span>
            <span v-else-if="sec.remarks > 0" class="remark-count">💬 {{ sec.remarks }}</span>
            <span v-if="sec.items.length > 0" class="todo-chevron">{{ isExpanded(sec) ? '▲' : '▼' }}</span>
          </div>
          <div v-if="isExpanded(sec)" class="todo-items">
            <div v-for="item in sec.items" :key="item.id" class="todo-row"
              :class="lineClass(item.id)" :data-id="item.id">
              <div class="todo-item" :class="{ resolved: item.type === 'done' }"
                @mousedown.left.prevent="dragOverview($event, sec, item)" @click="jumpToItem(item)">
                <span class="todo-item-icon">{{ icons[item.type] }}</span>
                <span class="todo-item-text">{{ item.text }}</span>
              </div>
              <div v-for="child in item.children" :key="child.id" class="todo-item child-remark"
                @click="jumpToItem(child)">
                <span class="todo-item-icon">💬</span>
                <span class="todo-item-text">{{ child.text }}</span>
              </div>
            </div>
          </div>
        </div>
      </template>
      <div v-else class="todo-empty">{{ display.emptyText }}</div>
    </div>

    <EditorContent :editor="editor" class="editor-content" @click="handleEditorClick" />

    <div v-if="backlinks.length" class="ref-panel">
      <button type="button" class="ref-toggle" @click="expanded = !expanded" :aria-expanded="expanded">
        <span>↩　被 {{ backlinks.length }} 条便笺引用</span>
        <span>{{ expanded ? '收起 ︾' : '查看 ︽' }}</span>
      </button>
      <div v-if="expanded" class="ref-items">
        <button v-for="note in backlinks" :key="note.id" :title="note.title" @click="openNote(note.id)">
          ↗　{{ note.title }}
        </button>
      </div>
    </div>

    <div v-if="message" role="status" class="link-notice">{{ message }}</div>
    <div v-if="menu" class="ref-shade" @mousedown.self="menu = null" @contextmenu.prevent.self="menu = null">
      <div class="ref-menu" :style="{ left: menu.left + 'px', top: menu.top + 'px' }">
        <button @click="openNote(menu.node.attrs.id)">打开便笺</button>
        <button @click="showPicker(menu)">更换关联</button>
        <button @click="unlink" title="保留标题文字">取消关联</button>
      </div>
    </div>
    <NotePicker v-if="dialog" :notes="notes" :note-id="props.noteId" :initial="dialog.query"
      :replacing="!!dialog.node" :ready="ready" :busy="busy" :error="linkError"
      @cancel="cancel" @choose="choose" />

    <!-- H1 模块拖拽排序 overlays（在 contenteditable 外，不干扰编辑） -->
    <div class="drag-overlay-layer" aria-hidden="true">
      <!-- 拖拽手柄：悬停 H1 时浮现（hoveredZoneIdx 控制） -->
      <div
        v-for="zone in dragZones"
        :key="zone.id"
        class="drag-zone"
        :class="{ visible: hoveredZoneIdx === zone.index }"
        :style="{ top: zone.top, left: zone.left, height: zone.height }"
        @mouseenter="hoveredZoneIdx = zone.index"
        @mouseleave="hoveredZoneIdx = -1"
        @mousedown.left.prevent.stop="startSectionDrag($event, zone.index)"
      ></div>
      <!-- 源区域半透明遮罩 -->
      <div
        v-if="sectionFade"
        class="drag-section-fade"
        :style="{ top: sectionFade.top, height: sectionFade.height }"
      ></div>
      <!-- 插入指示线：渲染在遮罩之后，确保始终在最上层 -->
      <div v-if="insertTop" class="drag-insert-line active" :style="{ top: insertTop }"></div>
    </div>
  </div>
</template>
