// 合并相邻的编号列表，保留 marked 已识别的同级无序列表。
export function fixOrderedListStructure(html) {
  if (!html) return ''
  const div = document.createElement('div')
  div.innerHTML = html

  let changed = true
  while (changed) {
    changed = false
    const children = Array.from(div.children)
    for (let i = 1; i < children.length; i++) {
      if (children[i - 1].tagName === 'OL' && children[i].tagName === 'OL') {
        while (children[i].firstChild) children[i - 1].appendChild(children[i].firstChild)
        children[i].remove(); changed = true; break
      }
    }
  }

  return div.innerHTML
}
