import TurndownService from 'turndown'
import { marked } from 'marked'
import { linkTarget, linkMarkdown } from './noteLinks'
import { fixOrderedListStructure } from './fixOrderedListStructure'

const td = new TurndownService({
  headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced',
  // 空节点先于普通规则处理。只给空一级标题保留标准 ATX 行。
  blankReplacement(_, node) {
    if (node.nodeName === 'H1') return '\n\n#\n\n'
    return node.isBlock ? '\n\n' : ''
  },
})
td.addRule('noteReference', {
  filter: node => node.nodeName === 'SPAN' && node.hasAttribute('data-qb-note'),
  replacement: (_, node) => linkMarkdown(node.dataset.qbNote, node.textContent),
})
td.addRule('underline', {
  filter: ['u'],
  replacement: content => `<u>${content}</u>`,
})
td.keep(['u'])
td.addRule('listItemParagraph', {
  filter: node => node.nodeName === 'P' && node.parentNode?.nodeName === 'LI',
  replacement: (content, node) => node.previousElementSibling ? '\n\n' + content : content,
})
td.addRule('orderedListItem', {
  filter: node => node.nodeName === 'LI' && node.parentNode?.nodeName === 'OL',
  replacement: (content) => {
    // 续行缩进3格（与"1. "等宽），防止嵌套 bullet 被 marked 解析为独立列表
    const body = content
      .replace(/^\n+/, '')
      .replace(/\n+$/, '')
      .replace(/\n/g, '\n   ')
    return '\n1. ' + body
  },
})
td.addRule('statusMark', {
  filter: node => node.nodeName === 'SPAN' && node.hasAttribute('data-status'),
  replacement: (content, node) =>
    `<span data-status="${node.getAttribute('data-status')}">${content}</span>`,
})

// 显式记录空段落和软换行，避免 Markdown 折叠空白或改变标题层级。
td.addRule('hardBreak', {
  filter: 'br',
  replacement: (_, node) => node.hasAttribute('data-qb-empty')
    ? '<span data-qb-empty="1"></span>' : '<br>',
})

export function toMarkdown(html) {
  const root = document.createElement('div')
  root.innerHTML = html
  const last = root.lastElementChild
  // Tiptap 自动在非段落节点后加一个可输入的尾段，载入时会补回。
  if (last?.matches('p:empty') && !last.previousElementSibling?.matches('p')) last.remove()
  for (const p of root.querySelectorAll('p:empty')) {
    p.innerHTML = '<br data-qb-empty="1">'
  }
  return td.turndown(root)
}

export function fromMarkdown(md) {
  // marked 已按缩进解析嵌套。不可把后续同级无序列表强行移入有序列表。
  const root = document.createElement('div')
  root.innerHTML = fixOrderedListStructure(marked.parse(md))
  for (const a of root.querySelectorAll('a[href]')) {
    const id = linkTarget(a.getAttribute('href'))
    if (!id) continue
    const ref = document.createElement('span')
    ref.dataset.qbNote = id
    ref.textContent = a.textContent || '无标题'
    a.replaceWith(ref)
  }
  // 图片扩展使用块级节点，去掉 Markdown 生成的单图段落，避免反复重开时增行。
  for (const img of root.querySelectorAll('p > img:only-child')) {
    const p = img.parentElement
    if (p.childNodes.length !== 1) continue
    if (img.alt === '') img.removeAttribute('alt')
    p.replaceWith(img)
  }
  return root.innerHTML
}
