import { layoutBoard } from '../../../../src/shared/layout'
import { LIMITS, type Op } from '../../../../src/shared/ops'
import type { BoardSnapshot, Id, NodeOrigin } from '../../../../src/shared/types'
import { clip, rightOf, THEMES } from '../draft'
import { sourcesOf, type Grounding } from '../ground'
import { DraftRepair, parentLinks } from '../validate'
import type { Box } from './boxes'
import { CHECK_LABEL, CheckNotes } from './checks'

export interface PlaceBoxesOptions {
  snapshot: BoardSnapshot
  newId: (prefix: string) => Id
  anchor?: { x: number; y: number }
  /** Put every node in this existing box instead of creating boxes. */
  targetClusterId?: Id
  /** The map came from a file: every node from it gets `sources` (C1.6). */
  grounding?: Grounding
  /**
   * Who proposes the map, for each node's `origin` (C2.5). With `material` (a file or pasted text) a node is
   * grounded unless the model marked it general knowledge; a map from a topic is never grounded.
   */
  origin?: { by: NodeOrigin['by']; material: boolean }
}

export interface PlacedBoxes {
  /** Draft key to the node it became: a new one in the proposal, or a card already on the board. */
  ids: Map<string, Id>
  /** New nodes in the proposal, not counting check notes. */
  nodes: number
  warnings: string[]
}

/**
 * C1.5: repairs, lays out and places each box as it arrives, and yields its ops. Nothing sent ever moves
 * or goes away, so every prefix of the ops is a valid proposal. A link to a node in a later box is sent
 * with that box. Links that join only cards already on the board wait for the first new node, so a map
 * that adds no node yields nothing. A box's checks (LX27) become note nodes in that box, each linked to
 * the node it is about.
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
  const checks = new CheckNotes({ newId: o.newId, grounding: o.grounding, room: () => repair.reserve() })
  const titles = new Map<Id, string>()
  const about = (key: string) => {
    const id = ids.get(key)
    const title = id === undefined ? undefined : (titles.get(id) ?? o.snapshot.nodes.find((n) => n.id === id)?.title)
    return id === undefined || title === undefined ? undefined : { id, title }
  }
  const origin = (grounded: boolean) => (o.origin ? { origin: { by: o.origin.by, grounded } } : {})

  for await (const box of boxes) {
    const fresh = box.nodes.flatMap((n) => {
      const kept = repair.node(n)
      // Pages and the general mark come from the node as the model wrote it: a node merged into another adds none of its own.
      return kept ? [{ id: o.newId('n'), node: kept, pages: n.pages, general: n.general === true }] : []
    })
    for (const f of fresh) {
      ids.set(f.node.key, f.id)
      titles.set(f.id, f.node.title)
    }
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
    // Like links between board cards, checks wait for the proposal's first new node.
    const notes = box.checks && (added || fresh.length) ? checks.take(box.checks, about) : []

    const ops: Op[] = []
    if (fresh.length || notes.length) {
      const clusterId = target?.id ?? o.newId('c')
      const members = [...fresh.map((f) => f.id), ...notes.map((n) => n.id)]
      const inBox = new Set(members)
      const layout = await layoutBoard({
        clusters: [{ id: clusterId }],
        nodes: members.map((id) => ({ id, clusterId })),
        // Laid out from the node down to its note, so the note sits under the node it is about.
        edges: [...edges, ...notes.map((n) => ({ from: n.target, to: n.id }))].filter((e) => inBox.has(e.from) && inBox.has(e.to)),
      })
      const r = layout.clusters.get(clusterId)!
      const at = rows.place(r.w, r.h)
      if (!target) {
        const name = clip(box.name.replace(/\s+/g, ' ').trim())
        ops.push({ op: 'add_cluster', id: clusterId, name, theme: THEMES[placed % THEMES.length], x: at.x, y: at.y, w: r.w, h: r.h })
      }
      for (const { id, node, pages, general } of fresh) {
        const p = layout.nodes.get(id)!
        // General knowledge didn't come from the file, so it cites none of it (LX25).
        const data = {
          ...(node.takeaway ? { takeaway: node.takeaway } : {}),
          ...(o.grounding && !general ? { sources: sourcesOf(o.grounding, pages) } : {}),
          ...origin(!!o.origin?.material && !general),
        }
        ops.push({ op: 'add_node', id, clusterId, kind: 'concept', title: node.title, x: at.x + p.x - r.x, y: at.y + p.y - r.y, ...(Object.keys(data).length ? { data } : {}) })
      }
      // A note is the model's own point, so it is never grounded, though it cites the page it is about.
      for (const n of notes) {
        const p = layout.nodes.get(n.id)!
        ops.push({ op: 'add_node', id: n.id, clusterId, kind: 'note', title: n.title, x: at.x + p.x - r.x, y: at.y + p.y - r.y, data: { ...n.data, ...origin(false) } })
      }
      placed++
    }
    for (const e of edges) ops.push({ op: 'add_edge', ...e })
    for (const n of notes) ops.push({ op: 'add_edge', id: o.newId('e'), from: n.id, to: n.target, label: 'custom', customLabel: CHECK_LABEL })
    if (!ops.length) continue
    if (!added && !fresh.length) {
      held.push(...ops)
      continue
    }
    added += fresh.length
    yield [...held, ...ops]
    held = []
  }
  return { ids, nodes: added, warnings: [...repair.finish(), ...checks.finish()] }
}

// About three boxes a row. ELK packs boxes better but needs all of them first, and a sent box can't move.
const ROW_WIDTH = 2400
/** Space between boxes: wide enough for links between boxes to run in the gaps (#tidy-layout). */
const GAP = 220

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
