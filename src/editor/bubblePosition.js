export function bubblePosition(wrap, menu, start, end) {
  const clamp = (value, max) => Math.max(0, Math.min(value, max))
  const left = (start.left + end.left - menu.width) / 2 - wrap.left
  const above = start.top - wrap.top - menu.height - 6
  const top = above >= 0 ? above : end.bottom - wrap.top + 6
  return {
    left: clamp(left, wrap.width - menu.width) + 'px',
    top: clamp(top, wrap.height - menu.height) + 'px',
  }
}
