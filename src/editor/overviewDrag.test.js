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
