<script setup>
import { ref, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import NoteEditor from './NoteEditor.vue'
import { createSaveQueue } from '../saveQueue'

const appWindow = getCurrentWindow()
const props = defineProps({ noteId: String })

const isFloating = ref(false)
const progressMode = ref(false)
const initialContent = ref('')
const isLoaded = ref(false)
const noteTitle = ref('')
const isTitleEditing = ref(false)
const titleInputRef = ref(null)
let titleBeforeEdit = ''
const loadError = ref('')
const actionError = ref('')

let saveTimer = null
let latestMd = ''
let unlistenClose = null

const saveError = ref('')
const closing = ref(false)
let flush
const position = () => invoke('get_window_position')

async function loadNote() {
  try {
    const [data, pos] = await Promise.all([
      invoke('read_note', { id: props.noteId }),
      position(),
    ])
    initialContent.value = data.content
    isFloating.value = data.meta.floating
    progressMode.value = Boolean(data.meta.progress_mode)
    noteTitle.value = data.meta.title
    latestMd = data.content
    const snapshot = geometry => ({
      ...geometry, title: isTitleEditing.value ? titleBeforeEdit : noteTitle.value,
      content: latestMd, floating: isFloating.value, progressMode: progressMode.value,
    })
    flush = createSaveQueue(
      snapshot(pos),
      async () => snapshot(await position()),
      (next, original) => invoke('save_note', { id: props.noteId, ...next, original }),
    )
    isLoaded.value = true
  } catch (e) {
    console.error('load note error', e)
    loadError.value = '该便笺读取失败'
  }
}

async function saveNote() {
  if (!isLoaded.value) return true
  try {
    await flush()
    saveError.value = ''
    return true
  } catch (e) {
    saveError.value = '保存失败，内容仍在窗口中。' + String(e)
    return false
  }
}

function onContentChange(md) {
  latestMd = md
  clearTimeout(saveTimer)
  saveTimer = setTimeout(saveNote, 500)
}

function toggleProgressMode() {
  progressMode.value = !progressMode.value
  saveNote()
}

async function toggleFloating() {
  isFloating.value = !isFloating.value
  await invoke('set_always_on_top', { value: isFloating.value })
  saveNote()
}

async function newNote() {
  try {
    const id = await invoke('create_note')
    await invoke('open_note_window', { id })
  } catch (e) {
    console.error('create note error', e)
    actionError.value = '新建便签失败'
  }
}

function minimize() {
  appWindow.minimize()
}

// 原生拖动会吞掉第二次点击。超过移动阈值才把手势交给系统。
function startDrag(e) {
  if (isTitleEditing.value || !isLoaded.value || e.button !== 0 || e.target.closest('button,input')) return
  stopDrag()
  const move = event => {
    if (!(event.buttons & 1)) return stopDrag()
    if (Math.hypot(event.clientX - e.clientX, event.clientY - e.clientY) < 4) return
    stopDrag()
    appWindow.startDragging().catch(console.error)
  }
  stopDrag = () => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', stopDrag)
    window.removeEventListener('blur', stopDrag)
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', stopDrag)
  window.addEventListener('blur', stopDrag)
}

let stopDrag = () => {}
function doubleClickTitle(e) {
  if (!e.target.closest('button,input')) startEditTitle()
}

async function startEditTitle() {
  if (!isLoaded.value || isTitleEditing.value) return
  stopDrag()
  titleBeforeEdit = noteTitle.value
  isTitleEditing.value = true
  await nextTick()
  titleInputRef.value?.focus()
  titleInputRef.value?.select()
}

async function finishEditTitle() {
  if (!isTitleEditing.value) return
  isTitleEditing.value = false
  noteTitle.value = noteTitle.value.trim() || titleBeforeEdit
  await saveNote()
}

function cancelEditTitle() {
  noteTitle.value = titleBeforeEdit
  isTitleEditing.value = false
}

function closeWindow() {
  if (!closing.value) appWindow.close()
}

onMounted(async () => {
  unlistenClose = await appWindow.onCloseRequested(async event => {
    if (closing.value) {
      event.preventDefault()
      return
    }
    closing.value = true
    if (isTitleEditing.value) {
      noteTitle.value = noteTitle.value.trim() || titleBeforeEdit
      isTitleEditing.value = false
    }
    clearTimeout(saveTimer)
    if (!await saveNote()) {
      event.preventDefault()
      closing.value = false
    }
  })
  await loadNote()
})

onBeforeUnmount(() => {
  clearTimeout(saveTimer)
  stopDrag()
  unlistenClose?.()
})
</script>

<template>
  <div class="note-window" :inert="closing">
    <div class="note-titlebar" @mousedown="startDrag" @dblclick="doubleClickTitle">
      <!-- 左侧拖动把手 -->
      <div class="titlebar-drag"></div>

      <!-- 标题区域：拖动 = 移动窗口；点 ✎ = 编辑标题 -->
      <div class="titlebar-title" title="双击编辑标题，按住拖动窗口">
        <template v-if="!isTitleEditing">
          <span class="title-text">{{ noteTitle || '无标题' }}</span>
          <button class="btn-title-edit" @mousedown.stop @click.stop="startEditTitle" title="编辑标题">✎</button>
        </template>
        <input
          v-else
          ref="titleInputRef"
          class="title-input"
          v-model="noteTitle"
          @blur="finishEditTitle"
          @keydown.enter="!$event.isComposing && finishEditTitle()"
          @keydown.escape="cancelEditTitle"
          @mousedown.stop
          @click.stop
        />
      </div>

      <div class="titlebar-actions">
        <button
          class="btn-icon pin-btn"
          :class="{ floating: isFloating }"
          @click="toggleFloating"
          :title="isFloating ? '取消置顶' : '置顶'"
        >📌</button>
        <button class="btn-icon" @click="newNote" title="新建便签">＋</button>
        <button class="btn-icon" @click="minimize" title="最小化">—</button>
        <button class="btn-icon btn-close" @click="closeWindow" title="关闭">✕</button>
      </div>
    </div>

    <div v-if="actionError" class="note-action-error">{{ actionError }}</div>

    <div v-if="saveError" class="note-action-error" role="alert">
      {{ saveError }} <button @click="saveNote">重试保存</button>
    </div>
    <div v-if="loadError" class="note-error">{{ loadError }}</div>
    <NoteEditor
      v-else-if="isLoaded"
      :initial-content="initialContent"
      :note-id="props.noteId"
      :save-source="saveNote"
      :progress-mode="progressMode"
      @toggle-progress-mode="toggleProgressMode"
      @change="onContentChange"
    />
  </div>
</template>

<style scoped>
.note-action-error {
  padding: 8px 14px;
  color: #b91c1c;
  background: #fef2f2;
  border-bottom: 1px solid #fecaca;
  font-size: 13px;
}
.note-error {
  padding: 24px;
  text-align: center;
  color: #b91c1c;
  font-size: 14px;
}
</style>
