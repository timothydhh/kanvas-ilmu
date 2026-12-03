import { layoutBoard } from '../../../../src/shared/layout'
import { LIMITS, type Op } from '../../../../src/shared/ops'
import type { BoardSnapshot, Id } from '../../../../src/shared/types'
import { clip, rightOf, THEMES, UPWARD } from '../draft'
import { sourcesOf, type Grounding } from '../ground'
import { DraftRepair, parentLinks } from '../validate'
import type { Box } from './boxes'

export interface PlaceBoxesOptions {
  snapshot: BoardSnapshot
  newId: (prefix: string) => Id
  anchor?: { x: number; y: number }
  /** Put every node in this existing box instead of creating boxes. */
  targetClusterId?: Id
  /** The map came from a file: every node gets `sources` (C1.6). */
  grounding?: Grounding
}

export interface PlacedBoxes {
  /** Draft key to the node it became: a new one in the proposal, or a card already on the board. */
  ids: Map<string, Id>
  /** New nodes in the proposal. */
  nodes: number
  warnings: string[]
}

/**
 * C1.5: repairs, lays out and places each box as it arrives, and yields its ops. Nothing sent ever moves
 * or goes away, so every prefix of the ops is a valid proposal. A link to a node in a later box is sent
 * with that box. Links that join only cards already on the board wait for the first new node, so a map
 * that adds no node yields nothing.
 */
export async function* placeBoxes(boxes: AsyncIterable<Box> | Iterable<Box>, o: PlaceBoxesOptions): AsyncGenerator<Op[], PlacedBoxes, void> {
  const repair = new DraftRepair({ snapshot: o.snapshot, targetClusterId: o.targetClusterId }, { waitForLaterNodes: true })
  const target = o.targetClusterId ? o.snapshot.clusters.find((c) => c.id === o.targetClusterId) : undefined
  // A target box gets its nodes just below it; the user drags them in on accept, as with a whole map.
  const rows = new RowPacker(target ? { x: target.x, y: target.y + target.h } : (o.anchor ?? { x: rightOf(o.snapshot), y: 0 }))
  const ids = new Map<string, Id>()
  let placed = 0
  let added = 0
  // Links between board cards only, held until the proposal has a node of its own.
  let held: Op[] = []

  for await (const box of boxes) {
    const fresh = box.nodes.flatMap((n) => {
      const kept = repair.node(n)
      // Pages come from the node as the model wrote it: a node merged into another adds none of its own.
      return kept ? [{ id: o.newId('n'), node: kept, pages: n.pages }] : []
    })
    for (const f of fresh) ids.set(f.node.key, f.id)
    for (const [k, id] of repair.existing) ids.set(k, id)
    for (const n of box.nodes) {
      const id = ids.get(repair.holder(n.key) ?? '')
      if (id && !ids.has(n.key)) ids.set(n.key, id)
    }
    const links = repair.links([
      ...parentLinks(box.nodes),
      ...box.nodes.flatMap((n) => (n.links ?? []).map((l) => ({ from: n.key, to: l.to, label: l.label }))),
    ])
    const edges = links.map((l) => ({ id: o.newId('e'), from: ids.get(l.from)!, to: ids.get(l.to)!, label: l.label }))

    const ops: Op[] = []
    if (fresh.length) {
      const clusterId = target?.id ?? o.newId('c')
      const inBox = new Set(fresh.map((f) => f.id))
      const layout = await layoutBoard({
        clusters: [{ id: clusterId }],
        nodes: fresh.map((f) => ({ id: f.id, clusterId })),
        edges: edges.filter((e) => inBox.has(e.from) && inBox.has(e.to)).map((e) => (UPWARD.has(e.label) ? { from: e.to, to: e.from } : e)),
      })
      const r = layout.clusters.get(clusterId)!
      const at = rows.place(r.w, r.h)
      if (!target) {
        const name = clip(box.name.replace(/\s+/g, ' ').trim())
        ops.push({ op: 'add_cluster', id: clusterId, name, theme: THEMES[placed % THEMES.length], x: at.x, y: at.y, w: r.w, h: r.h })
      }
      for (const { id, node, pages } of fresh) {
        const p = layout.nodes.get(id)!
        const data = { ...(node.takeaway ? { takeaway: node.takeaway } : {}), ...(o.grounding ? { sources: sourcesOf(o.grounding, pages) } : {}) }
        ops.push({ op: 'add_node', id, clusterId, kind: 'concept', title: node.title, x: at.x + p.x - r.x, y: at.y + p.y - r.y, ...(Object.keys(data).length ? { data } : {}) })
      }
      placed++
    }
    for (const e of edges) ops.push({ op: 'add_edge', ...e })
    if (!ops.length) continue
    if (!added && !fresh.length) {
      held.push(...ops)
      continue
    }
    added += fresh.length
    yield [...held, ...ops]
    held = []
  }
  return { ids, nodes: added, warnings: repair.finish() }
}

// About three boxes a row. ELK packs boxes better but needs all of them first, and a sent box can't move.
const ROW_WIDTH = 2400
const GAP = 120

/** Places boxes left to right in rows from `origin`, each for good as it comes, inside the world bounds. */
export class RowPacker {
  private readonly left: number
  private x: number
  private y: number
  private rowHeight = 0

  constructor(origin: { x: number; y: number }) {
    const { world } = LIMITS
    this.left = Math.max(world.minX, Math.min(origin.x, world.maxX - ROW_WIDTH))
    this.x = this.left
    this.y = Math.max(world.minY, Math.min(origin.y, world.maxY))
  }

  place(w: number, h: number): { x: number; y: number } {
    if (this.x > this.left && this.x + w > this.left + ROW_WIDTH) {
      this.x = this.left
      this.y += this.rowHeight + GAP
      this.rowHeight = 0
    }
    const { world } = LIMITS
    const at = { x: Math.min(this.x, world.maxX - w), y: Math.min(this.y, world.maxY - h) }
    this.x += w + GAP
    this.rowHeight = Math.max(this.rowHeight, h)
    return at
  }
}
