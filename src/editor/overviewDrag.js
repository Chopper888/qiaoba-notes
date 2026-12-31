// slot 为目标行之前的间隙；子备注连同父项一起测量。
export function dropSlot(rows, bounds, x, y) {
  if (!rows.length || x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return -1
  const i = rows.findIndex(r => y < (r.top + r.bottom) / 2)
  return i < 0 ? rows.length : i
}

// 只在指针位于面板内且仍有可滚动距离时请求下一帧。
function scrollStep(panel, { clientX, clientY }) {
  const { top, bottom, left, right } = panel.getBoundingClientRect()
  if (clientX < left || clientX > right || clientY < top || clientY > bottom) return 0
  const edge = Math.min(24, (bottom - top) / 2)
  const up = edge - (clientY - top)
  const down = edge - (bottom - clientY)
  if (up > 0) return -Math.min(panel.scrollTop, Math.ceil(up / 2))
  const remaining = panel.scrollHeight - panel.clientHeight - panel.scrollTop
  if (down > 0 && remaining > 0) return Math.min(remaining, Math.ceil(down / 2))
  return 0
}

export function startDrag(event, { preview, finish, reset, scrollPanel }) {
  if (event.button !== 0) return
  let dragging = false
  let active = true
  let frame = null
  let pointer
  function stopScroll() {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
  }
  function scheduleScroll() {
    if (!active || !scrollPanel || !scrollStep(scrollPanel, pointer)) return stopScroll()
    if (frame === null) frame = requestAnimationFrame(scroll)
  }
  function scroll() {
    frame = null
    if (!active) return
    const before = scrollPanel.scrollTop
    scrollPanel.scrollTop += scrollStep(scrollPanel, pointer)
    if (scrollPanel.scrollTop === before) return
    preview(pointer)
    scheduleScroll()
  }
  function move(e) {
    if (!dragging && Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 6) return
    dragging = true
    pointer = e
    preview(e)
    scheduleScroll()
  }
  function swallow(e) {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  // Escape 后鼠标可能仍按着。只吞掉这一轮产生的 click，下次按下立即解除。
  function suppressClick(released) {
    function clear() {
      window.removeEventListener('click', swallow, true)
      window.removeEventListener('mousedown', clear, true)
      window.removeEventListener('mouseup', release, true)
      window.removeEventListener('blur', clear)
    }
    function release() { setTimeout(clear, 0) }
    window.addEventListener('click', swallow, { capture: true, once: true })
    window.addEventListener('mousedown', clear, true)
    window.addEventListener('mouseup', release, true)
    window.addEventListener('blur', clear)
    if (released) release()
  }
  function cancel() {
    if (!active) return
    active = false
    stopScroll()
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    window.removeEventListener('blur', cancel)
    window.removeEventListener('keydown', keydown, true)
    reset()
  }
  function keydown(e) {
    if (e.key !== 'Escape') return
    if (dragging) suppressClick()
    cancel()
  }
  function up(e) {
    try {
      move(e)
      if (dragging) {
        dragging = false
        stopScroll()
        suppressClick(true)
        finish()
      }
    } finally {
      cancel()
    }
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
  window.addEventListener('blur', cancel)
  window.addEventListener('keydown', keydown, true)
  return () => {
    if (active && dragging) suppressClick()
    cancel()
  }
}
