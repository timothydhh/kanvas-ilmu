import { z } from 'zod'
import type { ExpandMode } from '../../../src/shared/ai'
import { LIMITS, type Op } from '../../../src/shared/ops'
import type { BoardSnapshot, ClusterTheme, EdgeLabel, GraphNode, Id } from '../../../src/shared/types'
import { dropKnownTitles } from './context'
import { ModelError } from './model'

/** Most nodes one proposal may add. */
export const MAX_DRAFT_NODES = 40

const key = z.string().min(1).max(40)
const title = z.string().trim().min(1).max(LIMITS.maxTitleLength)
const takeaway = z.string().trim().max(LIMITS.maxTakeawayLength)

/** Labels the model may use. `blocks` is for tasks and `custom` is for people, so neither is offered. */
export const DRAFT_EDGE_LABELS = ['prerequisite of', 'used in', 'example of', 'part of', 'contrasts with'] as const satisfies readonly EdgeLabel[]

/** What the model returns for a map. Keys are the model's own; final ids are assigned here, never by the model. */
export const MapDraftSchema = z.strictObject({
  groups: z.array(z.strictObject({ key, name: title })).max(20),
  nodes: z.array(z.strictObject({ key, title, takeaway: takeaway.optional(), group: key.optional() })).min(1).max(MAX_DRAFT_NODES),
  edges: z.array(z.strictObject({ from: key, to: key, label: z.enum(DRAFT_EDGE_LABELS) })).max(MAX_DRAFT_NODES * 3),
})
export type MapDraft = z.infer<typeof MapDraftSchema>

/** What the model returns when expanding one node. */
export const ExpandDraftSchema = z.strictObject({
  nodes: z.array(z.strictObject({ key, title, takeaway: takeaway.optional() })).min(1).max(5),
})
export type ExpandDraft = z.infer<typeof ExpandDraftSchema>

const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

/** Drops duplicate nodes (same title) and edges that point nowhere, loop, or repeat. Returns warnings for the stream. */
export function cleanDraft(draft: MapDraft): { draft: MapDraft; warnings: string[] } {
  const keep = new Map<string, string>()
  const byTitle = new Map<string, string>()
  const nodes: MapDraft['nodes'] = []
  for (const n of draft.nodes) {
    if (keep.has(n.key)) continue
    const first = byTitle.get(normalize(n.title))
    if (first) {
      keep.set(n.key, first)
      continue
    }
    byTitle.set(normalize(n.title), n.key)
    keep.set(n.key, n.key)
    nodes.push(n)
  }

  const seen = new Set<string>()
  const edges: MapDraft['edges'] = []
  for (const e of draft.edges) {
    const from = keep.get(e.from)
    const to = keep.get(e.to)
    const id = `${from}|${to}|${e.label}`
    if (!from || !to || from === to || seen.has(id)) continue
    seen.add(id)
    edges.push({ ...e, from, to })
  }

  const warnings: string[] = []
  const droppedNodes = draft.nodes.length - nodes.length
  const droppedEdges = draft.edges.length - edges.length
  if (droppedNodes) warnings.push(`Removed ${droppedNodes} duplicate ${droppedNodes === 1 ? 'node' : 'nodes'}.`)
  if (droppedEdges) warnings.push(`Removed ${droppedEdges} ${droppedEdges === 1 ? 'link' : 'links'} that repeated or pointed at nothing.`)
  return { draft: { groups: draft.groups, nodes, edges }, warnings }
}

// Placeholder layout: a plain grid per box. C1.3 (pipeline) and C1.4 (ELK layout) replace it.
const THEMES: ClusterTheme[] = ['emerald', 'amber', 'indigo', 'teal']
const COLS = 2
const CELL_W = 340
const CELL_H = 160
const PAD = 40
const HEADER = 80
const GAP = 120

export interface PlaceMapOptions {
  snapshot: BoardSnapshot
  newId: (prefix: string) => Id
  anchor?: { x: number; y: number }
  /** Put every node in this existing box instead of creating boxes. */
  targetClusterId?: Id
}

/** Turns a cleaned map draft into ops with final ids and positions. */
export function placeMapDraft(draft: MapDraft, o: PlaceMapOptions): Op[] {
  const groups = draft.groups.length ? draft.groups : [{ key: '', name: 'Generated map' }]
  const known = new Set(groups.map((g) => g.key))
  const members = new Map<string, MapDraft['nodes']>(groups.map((g) => [g.key, []]))
  for (const n of draft.nodes) members.get(n.group && known.has(n.group) ? n.group : groups[0].key)!.push(n)

  const ops: Op[] = []
  const ids = new Map<string, Id>()
  let x = o.anchor?.x ?? rightOf(o.snapshot)
  const y = o.anchor?.y ?? 0
  const target = o.targetClusterId ? o.snapshot.clusters.find((c) => c.id === o.targetClusterId) : undefined
  let row = 0

  groups.forEach((g, gi) => {
    const nodes = members.get(g.key) ?? []
    if (!nodes.length) return
    let clusterId: Id
    let ox: number
    let oy: number
    if (target) {
      // Below the box; the user drags them in when accepting, as in the mock.
      clusterId = target.id
      ox = target.x
      oy = target.y + target.h + PAD + row * CELL_H
      row += Math.ceil(nodes.length / COLS)
    } else {
      clusterId = o.newId('c')
      const rows = Math.ceil(nodes.length / COLS)
      const w = PAD * 2 + COLS * CELL_W - 40
      ops.push({ op: 'add_cluster', id: clusterId, name: g.name, theme: THEMES[gi % THEMES.length], x, y, w, h: HEADER + rows * CELL_H + PAD })
      ox = x
      oy = y
      x += w + GAP
    }
    nodes.forEach((n, i) => {
      const id = o.newId('n')
      ids.set(n.key, id)
      ops.push({
        op: 'add_node',
        id,
        clusterId,
        kind: 'concept',
        title: n.title,
        x: ox + PAD + (i % COLS) * CELL_W,
        y: oy + (target ? 0 : HEADER) + Math.floor(i / COLS) * CELL_H,
        ...(n.takeaway ? { data: { takeaway: n.takeaway } } : {}),
      })
    })
  })

  for (const e of draft.edges) {
    ops.push({ op: 'add_edge', id: o.newId('e'), from: ids.get(e.from)!, to: ids.get(e.to)!, label: e.label })
  }
  return ops
}

const EXPAND_EDGE: Record<ExpandMode, { label: EdgeLabel; customLabel?: string }> = {
  deeper: { label: 'part of' },
  example: { label: 'example of' },
  analogy: { label: 'custom', customLabel: 'analogy' },
}

export interface ExpandBoard {
  snapshot: BoardSnapshot
  /** Warnings for the stream are added here. */
  warnings: string[]
}

/**
 * New nodes go under the expanded node, each linked to it by the mode's label.
 * Given the board, suggestions that repeat the node, a node linked to it or a box sibling are dropped with a warning.
 */
export function placeExpandDraft(draft: ExpandDraft, node: GraphNode, mode: ExpandMode, newId: (prefix: string) => Id, board?: ExpandBoard): Op[] {
  const ops: Op[] = []
  const edge = EXPAND_EDGE[mode]
  const { kept, dropped } = board ? dropKnownTitles(draft.nodes, board.snapshot, node.id) : { kept: draft.nodes, dropped: 0 }
  // An empty batch would fail validation with a message that means nothing to the student.
  if (!kept.length) throw new ModelError('invalid_output', 'Every suggestion repeated a node that is already here. Try again or pick another mode.', true)
  if (board && dropped) board.warnings.push(`Dropped ${dropped} ${dropped === 1 ? 'suggestion' : 'suggestions'} that repeated a node already here.`)
  kept.forEach((n, i) => {
    const id = newId('n')
    ops.push({
      op: 'add_node',
      id,
      clusterId: node.clusterId,
      kind: 'concept',
      title: n.title,
      x: node.x + i * CELL_W,
      y: node.y + CELL_H,
      ...(n.takeaway ? { data: { takeaway: n.takeaway } } : {}),
    })
    ops.push({ op: 'add_edge', id: newId('e'), from: id, to: node.id, ...edge })
  })
  return ops
}

/** Headings become boxes and bullets become nodes. No model and no links (C1.8 builds on this). */
export function markdownToDraft(markdown: string): MapDraft {
  const groups: MapDraft['groups'] = []
  const nodes: MapDraft['nodes'] = []
  for (const raw of markdown.split('\n')) {
    const line = raw.trim()
    const heading = /^#{1,6}\s+(.+)$/.exec(line)
    const bullet = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line)
    if (heading) groups.push({ key: `g${groups.length + 1}`, name: clip(heading[1]) })
    else if (bullet && nodes.length < MAX_DRAFT_NODES) {
      if (!groups.length) groups.push({ key: 'g1', name: 'Imported' })
      nodes.push({ key: `n${nodes.length + 1}`, title: clip(bullet[1]), group: groups[groups.length - 1].key })
    }
  }
  return { groups: groups.filter((g) => nodes.some((n) => n.group === g.key)), nodes, edges: [] }
}

const clip = (s: string) => (s.length > LIMITS.maxTitleLength ? `${s.slice(0, LIMITS.maxTitleLength - 1)}…` : s)

function rightOf(snapshot: BoardSnapshot): number {
  if (!snapshot.clusters.length && !snapshot.nodes.length) return 0
  return Math.max(...snapshot.clusters.map((c) => c.x + c.w), ...snapshot.nodes.map((n) => n.x + 300)) + 200
}
