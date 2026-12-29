import { describe, expect, it, afterEach, vi } from 'vitest'
import { ref, nextTick } from 'vue'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { NoteReference, bracketPair, insertReference, linkMarkdown, linkTarget, referencesNote, searchNotes } from './noteLinks'
import { toMarkdown, fromMarkdown } from './markdown'

const id = '20261229_123456_000000000_1'
const entry = { id, title: '记录暗号相关内容', preview: '工作记录' }
let ed
const target = ref(entry)
function init(content = '<p>甲乙</p>') {
  target.value = entry
  const open = vi.fn(), menu = vi.fn()
  ed = new Editor({
    extensions: [StarterKit, NoteReference.configure({ lookup: () => target.value, open, menu })],
    content: "",
  })
  ed.commands.setContent(content, { emitUpdate: false })
  return { open, menu }
}
afterEach(() => ed?.destroy())

describe('便笺关联', () => {
  it.each(['暗号', 'A [B] (副本) & <测试> _选项_ **状态**', '【一】|【二】', 'x@example.com', '“文字”', 'H1 # 任务 [x]'])('标题 %s 往返', title => {
    init()
    expect(insertReference(ed, 2, 2, { id, title })).toBe(true)
    const before = ed.getJSON()
    const md = toMarkdown(ed.getHTML())
    expect(referencesNote(md, id)).toBe(true)
    ed.commands.setContent(fromMarkdown(md))
    expect(ed.getJSON()).toEqual(before)
    expect(toMarkdown(ed.getHTML())).toBe(md)
  })
  it('列表、软换行与外链共存', () => {
    init(fromMarkdown('1. 查看<br>'+linkMarkdown(id, entry.title)+'\n1. [网页](https://example.org)'))
    expect(ed.getHTML()).toContain('data-qb-note=')
    expect(ed.getHTML()).toContain('href="https://example.org"')
    const json = ed.getJSON()
    ed.commands.setContent(fromMarkdown(toMarkdown(ed.getHTML())))
    expect(ed.getJSON()).toEqual(json)
  })
  it('只显示最新标题，不触发正文保存，失效时标灰', async () => {
    const {open, menu} = init()
    insertReference(ed, 1, 1, entry)
    const update = vi.fn()
    ed.on('update', update)
    const chip = ed.view.dom.querySelector('.note-reference')
    chip.click()
    expect(open).toHaveBeenCalledWith(id)
    chip.dispatchEvent(new MouseEvent('contextmenu'))
    expect(menu.mock.calls[0][1]).toBe(1)
    target.value = {...entry, title:'改名后'}
    await nextTick()
    expect(chip.textContent).toBe('改名后')
    target.value = null
    await nextTick()
    expect(chip.classList.contains('unavailable')).toBe(true)
    expect(update).not.toHaveBeenCalled()
  })
  it('同名不同 ID，替换只改当前链接', () => {
    init()
    insertReference(ed, 1, 1, entry)
    insertReference(ed, 2, 2, entry)
    insertReference(ed, 1, 2, { ...entry, id:'other' })
    const md = toMarkdown(ed.getHTML())
    expect(referencesNote(md, id)).toBe(true)
    expect(referencesNote(md, 'other')).toBe(true)
  })
  it('反向引用按来源去重，忽略代码和部分匹配', () => {
    const ref = linkMarkdown(id, '示例')
    const docs = [ref + ref, '    ' + ref, '`' + ref + '`', '纯文字 qbnote:'+id, linkMarkdown(id+'0','相似')]
    expect(docs.filter(d => referencesNote(d, id))).toHaveLength(1)
  })
  it('搜索标题和摘要，过滤自身和损坏的文件', () => {
    const other = { id:'test', title:'其他便笺', preview:'暗号' }
    expect(searchNotes([other,entry,{...entry,id:'broken',error:true}], '暗号', 'self')).toEqual([entry,other])
    expect(searchNotes([other,entry], '暗号', id)).toEqual([other])
  })
  it('只接受有效 ID，代码块不允许关联', () => {
    for (const value of ['https://example.org','qbnote:','qbnote:../hello','qbnote:file/name','qbnote:foo?x=1']) expect(linkTarget(value)).toBeNull()
    init('<pre><code>示例</code></pre>')
    expect(insertReference(ed,1,1,entry)).toBe(false)
  })
})

it.each([['[[', 2, 2], ['【【】】', 2, 4], ['【【】】',4,4], ['[[]]',2,4]])('识别快捷输入 %s', (text, caret, length) => {
  init('<p>甲'+text+'乙</p>')
  ed.commands.setTextSelection(2 + caret)
  expect(bracketPair(ed.state)).toEqual({ from: 2, to: 2+length })
  ed.commands.deleteRange(bracketPair(ed.state))
  expect(ed.getText()).toBe('甲乙')
})
it('代码内的双括号保留不触发', () => {
  init('<pre><code>[[</code></pre>')
  ed.commands.setTextSelection(3)
  expect(bracketPair(ed.state)).toBeNull()
})
