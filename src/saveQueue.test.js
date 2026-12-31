import { expect, it, vi } from 'vitest'
import { createSaveQueue } from './saveQueue'

const initial = { content: '甲\n\n\n\n乙', x: 0 }
it.each([false, true])('只读打开并关闭 progressMode=%s 不写盘', async progressMode => {
  const saved = { ...initial, progressMode }
  const persist = vi.fn()
  const flush = createSaveQueue(saved, () => ({ ...saved }), persist)
  await flush()
  await flush()
  expect(persist).not.toHaveBeenCalled()
})
it('开启与关闭分别写入明确布尔值，正文保持原字节', async () => {
  let progressMode = false
  const snapshot = () => ({ ...initial, progressMode })
  const persist = vi.fn()
  const flush = createSaveQueue(snapshot(), snapshot, persist)
  progressMode = true
  await flush()
  progressMode = false
  await flush()
  await flush()
  expect(persist.mock.calls).toEqual([true, false].map(mode =>
    [{ ...initial, progressMode: mode }, initial.content]))
})
it('开启写盘期间连续切换，最终关闭不被旧基线跳过', async () => {
  let progressMode = false, release
  const snapshot = () => ({ ...initial, progressMode })
  const persist = vi.fn().mockImplementationOnce(() => new Promise(r => { release = r }))
  const flush = createSaveQueue(snapshot(), snapshot, persist)
  progressMode = true
  const opening = flush()
  await vi.waitFor(() => expect(release).toBeDefined())
  const pending = [false, true, false].map(mode => {
    progressMode = mode
    return flush()
  })
  release()
  await Promise.all([opening, ...pending])
  expect(persist.mock.calls.map(([next]) => next.progressMode)).toEqual([true, false])
})
it('关闭模式写入失败后保留选择，按旧基线重试一次', async () => {
  const persist = vi.fn().mockRejectedValueOnce(new Error('写入失败'))
  const next = { ...initial, progressMode: false }
  const flush = createSaveQueue({ ...initial, progressMode: true }, () => next, persist)
  await expect(flush()).rejects.toThrow('写入失败')
  await flush()
  await flush()
  expect(persist.mock.calls).toEqual([[next, initial.content], [next, initial.content]])
})

it('浏览及关闭不写入，移动窗口保留旧正文', async () => {
  let state = { ...initial }
  const persist = vi.fn()
  const flush = createSaveQueue(initial, () => state, persist)
  await flush()
  expect(persist).not.toHaveBeenCalled()
  state = { ...state, x: 42 }
  await flush()
  expect(persist).toHaveBeenCalledWith(state, initial.content)
})
it('失败可重试，保存成功后不重复写入', async () => {
  const persist = vi.fn().mockRejectedValueOnce(new Error('磁盘写入失败'))
  const flush = createSaveQueue(initial, () => ({ content: '新内容' }), persist)
  await expect(flush()).rejects.toThrow('磁盘写入失败')
  await flush()
  await flush()
  expect(persist).toHaveBeenCalledTimes(2)
  expect(persist.mock.calls[1][1]).toBe(initial.content)
})
it('快速关闭等待前次保存，新内容接续已确认版本', async () => {
  let content = '第一版', release
  const persist = vi.fn().mockImplementationOnce(() => new Promise(r => { release = r }))
  const flush = createSaveQueue(initial, () => ({content}), persist)
  const one = flush()
  await vi.waitFor(() => expect(release).toBeDefined())
  content = '最后一版'
  const two = flush()
  expect(persist).toHaveBeenCalledTimes(1)
  release()
  await Promise.all([one,two])
  expect(persist.mock.calls[1]).toEqual([{ content }, '第一版'])
})
