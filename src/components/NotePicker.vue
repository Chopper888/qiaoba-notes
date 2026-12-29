<script setup>
import { ref, computed, watch, onMounted, nextTick } from 'vue'
import { searchNotes } from '../editor/noteLinks'

const props = defineProps({
  notes: Array, noteId: String, initial: String, replacing: Boolean,
  busy: Boolean, ready: Boolean, error: String,
})
const emit = defineEmits(['choose', 'cancel'])
const query = ref(props.initial || '')
const selected = ref(0)
const creating = ref(false)
const input = ref(null)
const results = computed(() => searchNotes(props.notes, query.value, props.noteId))
const name = computed(() => query.value.trim())
const row = ref(null)

function move(delta) {
  const count = results.value.length
  if (creating.value || !count) return
  selected.value = (selected.value + delta + count) % count
  nextTick(() => row.value?.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' }))
}
function create() {
  if (!creating.value && !name.value) {
    creating.value = true
    nextTick(() => input.value.focus())
  } else if (name.value) emit('choose', { title: name.value })
}
function keys(e) {
  if (e.isComposing || e.keyCode === 229 || props.busy) return
  if (e.key === 'Escape') {
    if (creating.value) creating.value = false
    else emit('cancel')
  } else if (e.key === 'ArrowDown') move(1)
  else if (e.key === 'ArrowUp') move(-1)
  else if (e.key === 'Enter') {
    if (creating.value) create()
    else if (results.value[selected.value]) emit('choose', { target: results.value[selected.value] })
    else if (name.value && props.ready) create()
  } else return
  e.preventDefault()
}
watch([query, results], () => {
  selected.value = 0
  if (row.value) row.value.scrollTop = 0
})
onMounted(() => input.value.focus())
</script>

<template>
  <div class="pick-shade" @mousedown.self="emit('cancel')" @keydown.esc.stop="!$event.isComposing && !busy && !$event.defaultPrevented && emit('cancel')">
    <div class="picker" role="dialog" aria-modal="true" aria-label="关联便笺">
      <div class="pick-head">
        <strong>{{ creating ? '新建并关联' : replacing ? '更换关联' : '关联便笺' }}</strong>
        <button class="x" type="button" aria-label="关闭" @click="emit('cancel')">×</button>
      </div>
      <input ref="input" v-model="query" :placeholder="creating ? '输入新便笺标题' : '搜索标题或摘要'" maxlength="120"
        :disabled="busy" @keydown.stop="keys" />
      <div v-if="!creating" ref="row" class="results">
        <div v-if="!ready" class="hint">正在读取便笺…</div>
        <div v-else-if="!results.length" class="hint">{{ name ? '没有匹配的便笺' : '还没有其他便笺' }}</div>
        <button v-for="(n, i) in results" :key="n.id" :class="{ chosen: i === selected }" :disabled="busy"
          :title="n.title + '  ' + n.modified" @click="emit('choose', { target: n })">
          <span class="item-title">{{ n.title }}</span>
          <small>{{ n.preview || n.modified || '空白便笺' }}</small>
        </button>
      </div>
      <div v-if="error" class="warn" role="alert">{{ error }}</div>
      <button class="create" :disabled="busy || (creating && !name)" @click="create">
        {{ busy ? '正在关联…' : name ? '＋ 新建并关联「' + name + '」' : '＋ 新建并关联' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.pick-shade { position: absolute; inset: 0; z-index: 200; background: #4f481c2e; padding: 7px; display:flex; justify-content:center; align-items:flex-start; }
.picker { display:flex; flex-direction:column; width:100%; max-width:360px; max-height:100%; background:#fffefa; border:1px solid #ddd5b1; border-radius:10px; box-shadow:0 6px 24px #45370926; padding:10px; gap:8px; color:#433c24; font-size:13px; }
.pick-head {display:flex; align-items:center; justify-content:space-between;}
button { background:none; border:0; cursor:pointer; color:inherit; text-align:left; font:inherit; }
.x {font-size:19px; width:24px; line-height:20px; text-align:center; color:#756f5e}
input {background:white; border:1px solid #d6cfae; border-radius:6px; padding:7px 9px; font:inherit; outline:none; user-select:text; min-width:0}
input:focus {border-color:#b48a13; box-shadow:0 0 0 2px #ffefad85}
.results {min-height:0;overflow-y:auto;scrollbar-width:thin}
.results button { display:block; width:100%; padding:7px 8px; border-radius:5px; }
.chosen {background:#fff2b4}
.results button:hover, .x:hover {background:#f7eed4}
small,.item-title,.create {display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;}
.item-title {font-weight:600}
small {font-size:11px; margin-top:3px; color:#776f5c}
.hint {color:#8b8370; padding:14px 6px; text-align:center;}
.create {color:#785705; font-weight:600; border-top:1px solid #e9e1c3; padding:9px 3px 2px; flex-shrink:0;}
.create:hover {color:#171303}
.warn {font-size:12px; color:#a73524}
@media (max-height:260px) { .pick-shade {position:fixed;z-index:10000;} .picker {gap:4px;padding:6px} }
</style>
