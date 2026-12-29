// slot 为目标行之前的间隙；子备注连同父项一起测量。
export function dropSlot(rows, bounds, x, y) {
  if (!rows.length || x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return -1
  const i = rows.findIndex(r => y < (r.top + r.bottom) / 2)
  return i < 0 ? rows.length : i
}

export function startDrag(event, { preview, finish, reset }) {
  if (event.button !== 0) return
  let dragging = false
  let active = true
  function move(e) {
    if (!dragging && Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 6) return
    dragging = true
    preview(e)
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
    move(e)
    try {
      if (dragging) {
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
  return cancel
}
