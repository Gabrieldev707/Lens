import type { FlowDiagram, SequenceDiagram } from '@lens/schemas'

/**
 * Pure layout for the typed diagram specs (spec §19 "custom React diagram components").
 * No DOM measuring: text width is estimated, which is stable across webviews and testable.
 */

const CHAR_W = 6.7
const LINE_H = 15
const MAX_LINE_CHARS = 20
const MAX_LINES = 3

export function wrapLabel(label: string, maxChars = MAX_LINE_CHARS, maxLines = MAX_LINES): string[] {
  const words = label.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word
    if (candidate.length <= maxChars || current === '') {
      current = candidate.length > maxChars * 1.5 ? `${candidate.slice(0, maxChars * 1.5 - 1)}…` : candidate
    } else {
      lines.push(current)
      current = word
    }
  }
  if (current) lines.push(current)
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines)
    kept[maxLines - 1] = `${(kept[maxLines - 1] ?? '').replace(/…$/, '')}…`
    return kept
  }
  return lines
}

export interface PlacedNode {
  id: string
  x: number
  y: number
  w: number
  h: number
  lines: string[]
  group: string | null
  layer: number
}

export interface PlacedEdge {
  from: string
  to: string
  path: string
  label: string | null
  labelX: number
  labelY: number
  back: boolean
}

export interface PlacedGroup {
  id: string
  label: string
  x: number
  y: number
  w: number
  h: number
}

export interface FlowLayout {
  width: number
  height: number
  nodes: PlacedNode[]
  edges: PlacedEdge[]
  groups: PlacedGroup[]
}

const MARGIN = 16
const LAYER_GAP = 52
const NODE_GAP = 22
const GROUP_PAD = 12
const GROUP_LABEL = 18

/** Longest-path layering; edges closing a cycle are treated as back edges. */
function assignLayers(nodeIds: string[], edges: FlowDiagram['edges']): { layer: Map<string, number>; back: Set<number> } {
  const out = new Map<string, { to: string; index: number }[]>()
  edges.forEach((edge, index) => out.set(edge.from, [...(out.get(edge.from) ?? []), { to: edge.to, index }]))
  const state = new Map<string, 'visiting' | 'done'>()
  const back = new Set<number>()
  const order: string[] = []
  const visit = (id: string) => {
    state.set(id, 'visiting')
    for (const { to, index } of out.get(id) ?? []) {
      const s = state.get(to)
      if (s === 'visiting') back.add(index)
      else if (s === undefined) visit(to)
    }
    state.set(id, 'done')
    order.push(id)
  }
  for (const id of nodeIds) if (!state.has(id)) visit(id)
  order.reverse()

  const layer = new Map(nodeIds.map((id) => [id, 0]))
  for (const id of order) {
    for (const { to, index } of out.get(id) ?? []) {
      if (back.has(index) || to === id) continue
      layer.set(to, Math.max(layer.get(to) ?? 0, (layer.get(id) ?? 0) + 1))
    }
  }
  return { layer, back }
}

export function layoutFlow(diagram: FlowDiagram): FlowLayout {
  const ids = diagram.nodes.map((n) => n.id)
  const { layer, back } = assignLayers(ids, diagram.edges)
  const groupOrder = new Map(diagram.groups.map((g, i) => [g.id, i]))
  const inputOrder = new Map(ids.map((id, i) => [id, i]))

  const sized = diagram.nodes.map((node) => {
    const lines = wrapLabel(node.label)
    const longest = Math.max(...lines.map((l) => l.length))
    return {
      id: node.id,
      group: node.group,
      lines,
      w: Math.round(Math.min(190, Math.max(84, longest * CHAR_W + 26))),
      h: lines.length * LINE_H + 18,
      layer: layer.get(node.id) ?? 0,
    }
  })

  // Order nodes within each layer: by group (keeps boundaries contiguous), then by the
  // average position of their predecessors (barycenter), then by input order.
  const sparse: (typeof sized)[] = []
  for (const node of sized) (sparse[node.layer] ??= []).push(node)
  const layers = sparse.filter((row) => row !== undefined)
  const position = new Map<string, number>()
  layers.forEach((row) => {
    const bary = (id: string) => {
      const preds = diagram.edges.filter((e, i) => e.to === id && !back.has(i) && position.has(e.from))
      if (preds.length === 0) return inputOrder.get(id) ?? 0
      return preds.reduce((sum, e) => sum + (position.get(e.from) ?? 0), 0) / preds.length
    }
    row.sort((a, b) => {
      const ga = a.group === null ? Number.MAX_SAFE_INTEGER : (groupOrder.get(a.group) ?? 0)
      const gb = b.group === null ? Number.MAX_SAFE_INTEGER : (groupOrder.get(b.group) ?? 0)
      return ga - gb || bary(a.id) - bary(b.id) || (inputOrder.get(a.id) ?? 0) - (inputOrder.get(b.id) ?? 0)
    })
    row.forEach((node, i) => position.set(node.id, i))
  })

  const down = diagram.direction === 'down'
  const hasGroups = diagram.groups.length > 0
  const top = MARGIN + (hasGroups ? GROUP_LABEL + GROUP_PAD : 0)
  const placed: PlacedNode[] = []
  if (down) {
    const rowWidth = (row: typeof sized) => row.reduce((sum, n) => sum + n.w, 0) + NODE_GAP * Math.max(0, row.length - 1)
    const width = Math.max(...layers.map(rowWidth))
    let y = top
    for (const row of layers) {
      if (!row) continue
      let x = MARGIN + GROUP_PAD + (width - rowWidth(row)) / 2
      const rowHeight = Math.max(...row.map((n) => n.h))
      for (const node of row) {
        placed.push({ ...node, x, y: y + (rowHeight - node.h) / 2 })
        x += node.w + NODE_GAP
      }
      // With boundaries, leave room for the group title so edge labels never sit on it.
      y += rowHeight + LAYER_GAP + (hasGroups ? GROUP_PAD + GROUP_LABEL : 0)
    }
  } else {
    const colHeight = (row: typeof sized) => row.reduce((sum, n) => sum + n.h, 0) + NODE_GAP * Math.max(0, row.length - 1)
    const height = Math.max(...layers.map(colHeight))
    let x = MARGIN + GROUP_PAD
    for (const row of layers) {
      if (!row) continue
      let y = top + (height - colHeight(row)) / 2
      const colWidth = Math.max(...row.map((n) => n.w))
      for (const node of row) {
        placed.push({ ...node, x: x + (colWidth - node.w) / 2, y })
        y += node.h + NODE_GAP
      }
      x += colWidth + LAYER_GAP + (hasGroups ? GROUP_PAD * 2 : 0)
    }
  }

  const byId = new Map(placed.map((n) => [n.id, n]))
  const edges: PlacedEdge[] = diagram.edges.flatMap((edge, index) => {
    const a = byId.get(edge.from)
    const b = byId.get(edge.to)
    if (!a || !b) return []
    const isBack = back.has(index) || a.layer >= b.layer
    let path: string
    let labelX: number
    let labelY: number
    if (!isBack && down) {
      const [x1, y1, x2, y2] = [a.x + a.w / 2, a.y + a.h, b.x + b.w / 2, b.y]
      const dy = (y2 - y1) / 2
      path = `M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 - dy} ${x2},${y2}`
      ;[labelX, labelY] = [(x1 + x2) / 2, (y1 + y2) / 2]
    } else if (!isBack) {
      const [x1, y1, x2, y2] = [a.x + a.w, a.y + a.h / 2, b.x, b.y + b.h / 2]
      const dx = (x2 - x1) / 2
      path = `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`
      ;[labelX, labelY] = [(x1 + x2) / 2, (y1 + y2) / 2]
    } else if (down) {
      // Back/same-layer edges route around the right side so they never cross nodes.
      const [x1, y1, x2, y2] = [a.x + a.w, a.y + a.h / 2, b.x + b.w, b.y + b.h / 2]
      const bulge = Math.max(x1, x2) + 36
      path = `M${x1},${y1} C${bulge},${y1} ${bulge},${y2} ${x2},${y2}`
      ;[labelX, labelY] = [bulge - 6, (y1 + y2) / 2]
    } else {
      const [x1, y1, x2, y2] = [a.x + a.w / 2, a.y + a.h, b.x + b.w / 2, b.y + b.h]
      const bulge = Math.max(y1, y2) + 32
      path = `M${x1},${y1} C${x1},${bulge} ${x2},${bulge} ${x2},${y2}`
      ;[labelX, labelY] = [(x1 + x2) / 2, bulge - 6]
    }
    return [{ from: edge.from, to: edge.to, path, label: edge.label, labelX, labelY, back: isBack }]
  })

  const groups: PlacedGroup[] = diagram.groups.flatMap((group) => {
    const members = placed.filter((n) => n.group === group.id)
    if (members.length === 0) return []
    const minX = Math.min(...members.map((n) => n.x)) - GROUP_PAD
    const minY = Math.min(...members.map((n) => n.y)) - GROUP_PAD - GROUP_LABEL
    const maxX = Math.max(...members.map((n) => n.x + n.w)) + GROUP_PAD
    const maxY = Math.max(...members.map((n) => n.y + n.h)) + GROUP_PAD
    return [{ id: group.id, label: group.label, x: minX, y: minY, w: maxX - minX, h: maxY - minY }]
  })

  const extentX = Math.max(...placed.map((n) => n.x + n.w), ...groups.map((g) => g.x + g.w), ...edges.map((e) => e.labelX + 40))
  const extentY = Math.max(...placed.map((n) => n.y + n.h), ...groups.map((g) => g.y + g.h), ...edges.map((e) => e.labelY + 14))
  return { width: Math.ceil(extentX + MARGIN), height: Math.ceil(extentY + MARGIN), nodes: placed, edges, groups }
}

export interface SequenceLayout {
  width: number
  height: number
  actors: { label: string; x: number; lines: string[] }[]
  headerH: number
  colW: number
  steps: { fromX: number; toX: number; y: number; label: string; self: boolean }[]
}

export function layoutSequence(diagram: SequenceDiagram): SequenceLayout {
  const lines = diagram.actors.map((actor) => wrapLabel(actor, 16, 2))
  const colW = Math.max(96, ...lines.map((l) => Math.max(...l.map((s) => s.length)) * CHAR_W + 28))
  const headerH = Math.max(...lines.map((l) => l.length)) * LINE_H + 18
  const labelW = Math.max(...diagram.steps.map((s) => s.label.length)) * CHAR_W * 0.9
  const gap = Math.max(24, Math.min(160, labelW - colW + 24))
  const actors = diagram.actors.map((label, i) => ({ label, lines: lines[i] ?? [label], x: MARGIN + colW / 2 + i * (colW + gap) }))
  const xOf = new Map(actors.map((a) => [a.label, a.x]))
  const steps = diagram.steps.map((step, i) => {
    const fromX = xOf.get(step.from) ?? 0
    const toX = xOf.get(step.to) ?? 0
    return { fromX, toX, y: MARGIN + headerH + 30 + i * 42, label: step.label, self: step.from === step.to }
  })
  const width = MARGIN * 2 + actors.length * colW + (actors.length - 1) * gap
  const height = (steps.at(-1)?.y ?? MARGIN + headerH) + 34
  return { width: Math.ceil(width), height: Math.ceil(height), actors, headerH, steps, colW }
}

export const YES = /^(yes|sim|true|s|y|✓|✔|x)$/i
export const NO = /^(no|não|nao|false|n|-|—|✗|✕)$/i
