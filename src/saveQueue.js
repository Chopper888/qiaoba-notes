// 每次保存都基于上一笔已确认的内容。失败不会推进基线，允许再次提交。
export function createSaveQueue(initial, snapshot, persist) {
  let saved = initial
  let pending = Promise.resolve()
  return () => {
    const run = async () => {
      const next = await snapshot()
      if (Object.keys(next).every(key => saved[key] === next[key])) return
      await persist(next, saved.content)
      saved = next
    }
    pending = pending.then(run, run)
    return pending
  }
}
