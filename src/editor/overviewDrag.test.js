import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dropSlot, startDrag } from './overviewDrag'
import { bubblePosition } from './bubblePosition'

const mouse = (type, clientX = 0, clientY = 0) =>
  new MouseEvent(type, { clientX, clientY, bubbles: true, cancelable: true })
let cancel, preview, finish, reset, click
beforeEach(() => {
  preview = vi.fn()
  finish = vi.fn()
  reset = vi.fn()
  click = vi.fn()
  document.body.addEventListener('click', click)
})
afterEach(() => {
  cancel?.()
  vi.unstubAllGlobals()
  window.dispatchEvent(new Event('blur'))
  document.body.removeEventListener('click', click)
})
function press() {
  cancel = startDrag(mouse('mousedown'), { preview, finish, reset })
}

it('不足 6px 保留单击', () => {
  press()
  window.dispatchEvent(mouse('mousemove', 3, 4))
  window.dispatchEvent(mouse('mouseup', 5))
  document.body.click()
  expect(preview).not.toHaveBeenCalled()
  expect(finish).not.toHaveBeenCalled()
  expect(click).toHaveBeenCalledOnce()
  expect(reset).toHaveBeenCalledOnce()
})
it('6px 开始，松开时重算落点，只吞这次点击', () => {
  press()
  window.dispatchEvent(mouse('mousemove', 0, 6))
  expect(preview).toHaveBeenCalledOnce()
  window.dispatchEvent(mouse('mouseup', 10))
  expect(preview.mock.lastCall[0].clientX).toBe(10)
  expect(finish).toHaveBeenCalledOnce()
  document.body.click()
  expect(click).not.toHaveBeenCalled()
  document.body.dispatchEvent(mouse('mousedown'))
  document.body.click()
  expect(click).toHaveBeenCalledOnce()
})
it.each(['Escape', 'blur', 'unmount'])('%s 清理拖动和监听', reason => {
  press()
  window.dispatchEvent(mouse('mousemove', 9))
  if (reason === 'unmount') cancel()
  else if (reason === 'blur') window.dispatchEvent(new Event('blur'))
  else window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  window.dispatchEvent(mouse('mousemove', 12))
  window.dispatchEvent(mouse('mouseup', 15))
  if (reason === 'Escape') {
    document.body.click()
    expect(click).not.toHaveBeenCalled()
  }
  expect(preview).toHaveBeenCalledOnce()
  expect(finish).not.toHaveBeenCalled()
  expect(reset).toHaveBeenCalledOnce()
})
function pressInPanel(scrollTop = 0) {
  const panel = {
    scrollTop, clientHeight: 100, scrollHeight: 300,
    getBoundingClientRect: () => ({ left: 0, right: 100, top: 10, bottom: 110 }),
  }
  const frames = new Map()
  let id = 0
  vi.stubGlobal('requestAnimationFrame', fn => {
    frames.set(++id, fn)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', key => frames.delete(key))
  function tick() {
    for (const [key, fn] of [...frames]) {
      frames.delete(key)
      fn()
    }
  }
  cancel = startDrag(mouse('mousedown', 50, 60), { preview, finish, reset, scrollPanel: panel })
  return { panel, frames, tick }
}

it('长总览停在下边缘跨屏滚动，每帧用最新行位置更新插入槽，抵达底部停止', () => {
  const { panel, frames, tick } = pressInPanel()
  const slots = []
  preview.mockImplementation(({ clientX, clientY }) => {
    const rows = Array.from({ length: 15 }, (_, i) => ({
      top: 10 + i * 20 - panel.scrollTop, bottom: 30 + i * 20 - panel.scrollTop,
    }))
    slots.push(dropSlot(rows, panel.getBoundingClientRect(), clientX, clientY))
  })
  window.dispatchEvent(mouse('mousemove', 50, 109))
  window.dispatchEvent(mouse('mousemove', 50, 108))
  expect(frames.size).toBe(1)
  expect(slots.at(-1)).toBe(5)
  tick()
  expect(preview.mock.lastCall[0].clientY).toBe(108)
  expect(slots.at(-1)).toBe(5)
  tick()
  expect(slots.at(-1)).toBe(6)
  for (let i = 0; i < 25; i++) tick()
  expect(panel.scrollTop).toBe(200)
  expect(slots.at(-1)).toBe(15)
  expect(frames.size).toBe(0)
  window.dispatchEvent(mouse('mouseup', 50, 85))
  expect(slots.at(-1)).toBe(14)
  expect(finish).toHaveBeenCalledOnce()
})

it('进入上边缘反向滚动，回到中间、横向越界或到顶即停', () => {
  const { panel, frames, tick } = pressInPanel(20)
  window.dispatchEvent(mouse('mousemove', 50, 11))
  tick()
  expect(panel.scrollTop).toBeLessThan(20)
  window.dispatchEvent(mouse('mousemove', 50, 60))
  expect(frames.size).toBe(0)
  window.dispatchEvent(mouse('mousemove', 50, 109))
  window.dispatchEvent(mouse('mousemove', 101, 109))
  expect(frames.size).toBe(0)
  window.dispatchEvent(mouse('mousemove', 50, 11))
  tick()
  expect(panel.scrollTop).toBe(0)
  expect(frames.size).toBe(0)
})

it.each(['mouseup', 'Escape', 'blur', 'cancel'])('%s 立即停止边缘滚动并清除预览', reason => {
  const { panel, frames, tick } = pressInPanel()
  window.dispatchEvent(mouse('mousemove', 50, 109))
  tick()
  expect(frames.size).toBe(1)
  const offset = panel.scrollTop
  if (reason === 'cancel') cancel()
  else if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  else if (reason === 'blur') window.dispatchEvent(new Event('blur'))
  else window.dispatchEvent(mouse('mouseup', 50, 109))
  expect(frames.size).toBe(0)
  tick()
  window.dispatchEvent(mouse('mouseup', 50, 109))
  expect(panel.scrollTop).toBe(offset)
  expect(finish).toHaveBeenCalledTimes(reason === 'mouseup' ? 1 : 0)
  expect(reset).toHaveBeenCalledOnce()
})

it('子备注高度计入整行，四边越界均取消落点', () => {
  const rows = [{ top: 10, bottom: 70 }, { top: 70, bottom: 90 }]
  const slot = (x, y) => dropSlot(rows, { left: 20, right: 80, top: 10, bottom: 90 }, x, y)
  expect([slot(50, 35), slot(50, 41), slot(50, 89)]).toEqual([0, 1, 2])
  expect([slot(19, 35), slot(81, 35), slot(50, 9), slot(50, 91)]).toEqual([-1, -1, -1, -1])
})
const wrap = { left: 10, top: 20, width: 200, height: 140 }
it('200px 窗口按实际折行后尺寸翻到选区下方', () => {
  const menu = { width: 200, height: 64 }
  expect(bubblePosition(wrap, menu, { left: 20, top: 32 }, { left: 175, bottom: 50 }))
    .toEqual({ left: '0px', top: '36px' })
})
it.each([[0, 0], [110, 40], [215, 80]])('上方有空间，中心 %i 左右钳制', (x, left) => {
  const menu = { width: 120, height: 35 }
  expect(bubblePosition(wrap, menu, { left: x, top: 100 }, { left: x, bottom: 120 }))
    .toEqual({ left: left + 'px', top: '39px' })
})
it('多行选区下方也不足，钳制底边', () => {
  expect(bubblePosition(wrap, { width: 180, height: 80 }, { left: 10, top: 30 }, { left: 200, bottom: 145 }))
    .toEqual({ left: '5px', top: '60px' })
})
