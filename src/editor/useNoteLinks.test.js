import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h } from 'vue'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { useNoteLinks } from './useNoteLinks'
import { invoke } from '@tauri-apps/api/core'
import { linkMarkdown } from './noteLinks'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
const source = 'current'
const target = { id: 'target', title: '暗号', preview: '示例' }
let api, ed, app, saveSource
beforeEach(() => {
  invoke.mockReset().mockImplementation(async name => {
    if (name === 'list_notes') return [{...target, candidate:linkMarkdown(source,'源') + linkMarkdown(source,'源')}]
    if (name === 'create_note') return 'created'
  })
  saveSource = vi.fn(async () => true)
  app = createApp({
    setup() {
      api = useNoteLinks({noteId:source, saveSource}, () => ed)
      ed = new Editor({extensions:[StarterKit,api.extension], content:'<p>甲乙</p>',editorProps:{handleTextInput:api.handleTextInput}})
      return () => h('div')
    },
  })
  app.mount(document.createElement('div'))
})
afterEach(() => { app.unmount(); ed.destroy() })

it('英文连续两个左括号触发后插入链接，保留原光标两侧文字', async () => {
  ed.commands.setTextSelection(2)
  const type = text => {
    const {from, to} = ed.state.selection
    const handled = ed.view.someProp('handleTextInput', f => f(ed.view, from, to, text))
    if (!handled) ed.commands.insertContent(text)
  }
  type('[')
  expect(api.dialog.value).toBeNull()
  type('[')
  expect(api.dialog.value.from).toBe(2)
  await api.choose({target})
  expect(ed.getHTML()).toBe('<p>甲<span data-qb-note="target">暗号</span>乙</p>')
  expect(saveSource).toHaveBeenCalledOnce()
  expect(api.backlinks.value).toHaveLength(1)
})
it('新建后保存来源，再打开新目标',async () => {
  ed.commands.setTextSelection(2)
  api.showPicker()
  await api.choose({title:'测试新便笺'})
  expect(invoke).toHaveBeenCalledWith('create_note',{title:'测试新便笺'})
  expect(invoke).toHaveBeenLastCalledWith('open_note_window',{id:'created'})
  expect(ed.getHTML()).toContain('data-qb-note="created"')
  expect(saveSource.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder.at(-1))
})
it('更换后取消关联，只留下文字',async () => {
  api.showPicker()
  await api.choose({target})
  ed.view.dom.querySelector('.note-reference').dispatchEvent(new MouseEvent('contextmenu'))
  api.showPicker(api.menu.value)
  await api.choose({target:{id:'other',title:'另一条'}})
  expect(ed.getHTML()).not.toContain('target')
  ed.view.dom.querySelector('.note-reference').dispatchEvent(new MouseEvent('contextmenu'))
  await api.unlink()
  expect(ed.getHTML()).toBe('<p>另一条甲乙</p>')
})
it('创建失败不篡改正文，可重新操作',async () => {
  api.showPicker()
  invoke.mockRejectedValueOnce(new Error('无法写入'))
  await api.choose({title:'测试'})
  expect(ed.getText()).toBe('甲乙')
  expect(api.error.value).toContain('重试')
  expect(api.busy.value).toBe(false)
})
it('无效目标不能通过外部程序打开', async () => {
  await api.open('gone')
  expect(invoke).not.toHaveBeenCalledWith('open_note_window',expect.anything())
  expect(api.message.value).toContain('已删除')
})
