import { Mapping } from '@tiptap/pm/transform'
import { splitSections, moveToSlot } from './sectionReorder'
import { statusRuns } from './statusMark'

// 只派生展示结果，保留会话中的组对象、项目顺序和标识。
export function overviewDisplay(model, progressMode) {
  if (!model) return null
  if (!model.hasH1) {
    return progressMode ? { sections: [], emptyText: '暂无一级标题（#）' } : null
  }
  const sections = progressMode
    ? model.sections.filter(s => !s.implicit || s.items.length > 0)
    : model.visible
  return { sections, emptyText: sections.length ? '' : '当前没有待处理事项 ✓' }
}

export function pruneCollapsed(collapsed, sections) {
  const kept = new Set()
  for (const s of sections) {
    if (s.items.length > 0 && collapsed.has(s.id)) kept.add(s.id)
  }
  return kept
}

export function sectionAction(section) {
  if (section.items.length > 0) return 'toggle'
  return section.implicit ? null : 'jump'
}

function scanSection(section, identify) {
  const entries = []
  function visit(node, pos, ancestors) {
    if (node.type.name === 'listItem') ancestors = [...ancestors, pos]
    if (node.isTextblock) {
      for (const run of statusRuns(node, pos + 1)) {
        if (!run.text.trim()) continue
        const id = identify(node, pos, run.from, run.to)
        entries.push({ item: { ...run, id, children: [] }, ancestors })
      }
    } else {
      node.forEach((child, offset) => visit(child, pos + 1 + offset, ancestors))
    }
  }
  let pos = section.from
  for (const node of section.nodes) {
    visit(node, pos, [])
    pos += node.nodeSize
  }

  // 按正文顺序更新每个 li 自身最后出现的任务。子列表和后文均不能抢占父任务。
  const latest = new Map()
  const roots = []
  section.pending = section.remarks = 0
  for (const { item, ancestors } of entries) {
    if (item.type === 'remark') {
      section.remarks++
      let parent
      for (let i = ancestors.length - 2; i >= 0 && !parent; i--) parent = latest.get(ancestors[i])
      if (parent) {
        parent.children.push(item)
        continue
      }
    } else {
      if (item.type !== 'done') section.pending++
      if (ancestors.length) latest.set(ancestors.at(-1), item)
    }
    roots.push(item)
  }
  return roots.filter(item => item.type !== 'done' || item.children.length)
}

// 每个窗口各自持有。原节点跟随整章移动，局部改字后用事务映射接续旧标识。
export function createOverviewSession() {
  let nextId = 1
  let anchors = []
  const identities = new WeakMap()
  const orders = new Map()

  function read(doc, transactions = []) {
    const mapping = new Mapping()
    for (const tr of transactions) mapping.appendMapping(tr.mapping)
    const mapped = new Map()
    for (const { from, to, id } of anchors) {
      const start = mapping.map(from, 1)
      const end = mapping.map(to, -1)
      if (start < end) {
        mapped.set(start, id)
        // 行首直接打字会扩展同一个标记，此时任务起点留在插入内容之前。
        const left = mapping.map(from, -1)
        if (left < start && doc.resolve(left).sameParent(doc.resolve(start))) mapped.set(left, id)
      }
    }
    anchors = []
    const used = new Set()
    function identify(block, pos, from, to) {
      if (!identities.has(block)) identities.set(block, new Map())
      const offsets = identities.get(block)
      const offset = from - pos
      let id = offsets.get(offset) ?? mapped.get(from)
      if (!id || used.has(id)) id = nextId++
      used.add(id)
      offsets.set(offset, id)
      anchors.push({ from, to, id })
      return id
    }

    const sections = splitSections(doc)
    for (const s of sections) {
      s.id = s.implicit ? 0 : identify(s.nodes[0], s.from, s.from, s.from + s.nodes[0].nodeSize)
      s.items = scanSection(s, identify)
      const order = orders.get(s.id)
      if (order) {
        const rank = new Map(order.map((id, i) => [id, i]))
        s.items.sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length))
        orders.set(s.id, s.items.map(item => item.id))
      }
    }
    return { doc, sections, visible: sections.filter(s => s.items.length), hasH1: sections.length > 1 }
  }

  function moveItem(section, id, slot) {
    const moved = moveToSlot(section.items, section.items.findIndex(item => item.id === id), slot)
    if (!moved) return false
    orders.set(section.id, moved.map(item => item.id))
    section.items = moved
    return true
  }
  return { read, moveItem }
}
