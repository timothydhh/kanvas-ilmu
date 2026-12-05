import { z } from 'zod'
import type { ExpandMode } from '../../../src/shared/ai'
import { layoutBoard, NODE_HEIGHT, type Rect } from '../../../src/shared/layout'
import { LIMITS, type Op } from '../../../src/shared/ops'
import type { BoardSnapshot, ClusterTheme, EdgeLabel, GraphNode, Id, NodeOrigin } from '../../../src/shared/types'
import { dropKnownTitles } from './context'
import { MAX_SOURCES_PER_NODE } from './ground'
import { ModelError } from './model'
import type { CheckNote } from './stream/checks'

/** Most nodes one proposal may add. */
export const MAX_DRAFT_NODES = 40

export const key = z.string().min(1).max(40)
export const title = z.string().trim().min(1).max(LIMITS.maxTitleLength)
export const takeaway = z.string().trim().max(LIMITS.maxTakeawayLength)

/** Labels the model may use. `blocks` is for tasks and `custom` is for people, so neither is offered. */
export const DRAFT_EDGE_LABELS = ['prerequisite of', 'used in', 'example of', 'part of', 'contrasts with'] as const satisfies readonly EdgeLabel[]

// Any integer passes here; grounding drops pages the model wasn't shown, so a wrong page can't fail the whole map.
// Described before .optional() where it is used: a description on the wrapper is lost when the schema is sent.
export const pages = z
  .array(z.number().int())
  .max(20)
  .describe(`Numbers from the [page N] or [slide N] markers where this idea appears, most relevant first, at most ${MAX_SOURCES_PER_NODE}.`)

/** What the model returns for a map. Keys are the model's own; final ids are assigned here, never by the model. */
export const MapDraftSchema = z.strictObject({
  groups: z.array(z.strictObject({ key, name: title })).max(20),
  nodes: z
    .array(
      z.strictObject({
        key,
        title,
        takeaway: takeaway.optional(),
        group: key.optional(),
        pages: pages.optional(),
        // Lets the outline nest (PRD §8.3 step 2) without a second shape: each parent becomes a `part of` link.
        parent: key.describe('Key of the node this one is a part of, usually in the same group.').optional(),
      }),
    )
    .min(1)
    .max(MAX_DRAFT_NODES),
  edges: z.array(z.strictObject({ from: key, to: key, label: z.enum(DRAFT_EDGE_LABELS) })).max(MAX_DRAFT_NODES * 3),
})
export type MapDraft = z.infer<typeof MapDraftSchema>

/** Most discrepancy checks one map may add (LX27); later ones are left out. */
export const MAX_CHECKS = 3
/** Most checks one expand may add: it adds a few nodes about one idea. */
export const MAX_EXPAND_CHECKS = 1

/** How the material and the model disagree (LX27). */
export const CHECK_CASES = ['likely_error', 'interpretation', 'missing_context'] as const
export type CheckCase = (typeof CHECK_CASES)[number]

const checkText = (max: number) => z.string().trim().min(1).max(max)

/**
 * A point where the model believes the material is wrong, disputed or missing context (LX27). Flat, with optional
 * fields only, so it converts to OpenAI's strict mode. The node keeps the material's version; this becomes a note.
 */
export const CheckSchema = z.strictObject({
  node: key.describe('Key of the node in this map that the point is about.'),
  case: z
    .enum(CHECK_CASES)
    .describe('likely_error: you are confident the material has a factual mistake. interpretation: sources define or explain it differently. missing_context: it may be right in a context the material leaves out.'),
  says: checkText(300).describe('What the material says, briefly.'),
  alternative: checkText(300).describe('What you believe instead, or for missing_context the question to ask the student.'),
  page: z.number().int().describe('The [page N] or [slide N] number where the material says it.').optional(),
  reference: checkText(200).describe('Your own source for the alternative, such as a textbook or standard, if you can name one.').optional(),
})
export type Check = z.infer<typeof CheckSchema>

/** The custom label on the edge from a check note to the node it is about. */
export const CHECK_LABEL = 'check'

/** What the model returns when expanding one node. */
export const ExpandDraftSchema = z.strictObject({
  nodes: z.array(z.strictObject({ key, title, takeaway: takeaway.optional() })).min(1).max(5),
})

/** The key a check uses for the node being expanded, rather than one of the new nodes. */
export const EXPANDED_KEY = 'expanded'

/**
 * Expand with source passages from the student's material (C2.5): a new node may be general knowledge, and a point
 * where the material may be wrong becomes a check instead of a correction.
 */
export const ExpandMaterialDraftSchema = z.strictObject({
  nodes: z
    .array(
      z.strictObject({
        key,
        title,
        takeaway: takeaway.optional(),
        general: z.boolean().describe('True when the node is general knowledge you added, not taken from the source passages.').optional(),
      }),
    )
    .min(1)
    .max(5),
  checks: z
    .array(CheckSchema.extend({ node: key.describe(`Key of one of your new nodes, or "${EXPANDED_KEY}" for the node being expanded.`) }))
    .max(MAX_EXPAND_CHECKS)
    .describe('Points where the source passages may be wrong or disputed. Usually none.')
    .optional(),
})
export type ExpandDraft = z.infer<typeof ExpandMaterialDraftSchema>

export const THEMES: ClusterTheme[] = ['emerald', 'amber', 'indigo', 'teal']
// Expanded nodes sit in a row under the node they came from; whole maps go through layoutBoard.
const CELL_W = 340
/** Space between a node and the row of new nodes under it. */
const ROW_GAP = 68

/** A draft whose nodes may carry body text. Markdown import fills `content`; the model never does. */
export type PlaceableDraft = Omit<MapDraft, 'nodes'> & { nodes: (MapDraft['nodes'][number] & { content?: string })[] }

export interface PlaceMapOptions {
  snapshot: BoardSnapshot
  newId: (prefix: string) => Id
  anchor?: { x: number; y: number }
  /** Put every node in this existing box instead of creating boxes. */
  targetClusterId?: Id
  /** Draft keys that stand for cards already on the board, so edges can point at them. */
  existing?: ReadonlyMap<string, Id>
}

/** Turns a cleaned draft into ops with final ids. Positions come from the C1.4 layout. */
export async function placeMapDraft(draft: PlaceableDraft, o: PlaceMapOptions): Promise<Op[]> {
  const groups = draft.groups.length ? draft.groups : [{ key: '', name: 'Generated map' }]
  const known = new Set(groups.map((g) => g.key))
  const members = new Map<string, PlaceableDraft['nodes']>(groups.map((g) => [g.key, []]))
  for (const n of draft.nodes) members.get(n.group && known.has(n.group) ? n.group : groups[0].key)!.push(n)
  const target = o.targetClusterId ? o.snapshot.clusters.find((c) => c.id === o.targetClusterId) : undefined

  // Ids first, in stream order (each box, then its nodes), so the layout can key on them.
  const boxes: { id: Id; name: string; theme: ClusterTheme }[] = []
  const order: ({ box: (typeof boxes)[number] } | { id: Id; clusterId: Id; node: PlaceableDraft['nodes'][number] })[] = []
  const ids = new Map<string, Id>(o.existing)
  groups.forEach((g, gi) => {
    const nodes = members.get(g.key) ?? []
    if (!nodes.length) return
    let clusterId = target?.id
    if (!clusterId) {
      const box = { id: o.newId('c'), name: g.name, theme: THEMES[gi % THEMES.length] }
      boxes.push(box)
      order.push({ box })
      clusterId = box.id
    }
    for (const node of nodes) {
      const id = o.newId('n')
      ids.set(node.key, id)
      order.push({ id, clusterId, node })
    }
  })
  const edges = draft.edges.map((e) => ({ id: o.newId('e'), from: ids.get(e.from)!, to: ids.get(e.to)!, label: e.label }))

  const layout = await layoutBoard(
    {
      // A target box is laid out as if it were new, then the nodes go just below it; the user drags them in on accept.
      clusters: target ? [{ id: target.id }] : boxes,
      nodes: order.flatMap((item) => ('box' in item ? [] : [{ id: item.id, clusterId: item.clusterId }])),
      edges,
    },
    { origin: target ? { x: target.x, y: target.y + target.h } : (o.anchor ?? { x: rightOf(o.snapshot), y: 0 }) },
  )
  // checkBatch refuses positions outside the world, which a far anchor or a map near the edge would otherwise reach.
  const { dx, dy } = intoWorld([...layout.clusters.values(), ...[...layout.nodes.values()].map((p) => ({ ...p, w: 0, h: 0 }))])

  const ops: Op[] = order.map((item): Op => {
    if ('box' in item) {
      const r = layout.clusters.get(item.box.id)!
      return { op: 'add_cluster', ...item.box, x: r.x + dx, y: r.y + dy, w: r.w, h: r.h }
    }
    const { node } = item
    const p = layout.nodes.get(item.id)!
    const data = {
      ...(node.takeaway ? { takeaway: node.takeaway } : {}),
      ...(node.content ? { content: node.content } : {}),
    }
    return { op: 'add_node', id: item.id, clusterId: item.clusterId, kind: 'concept', title: node.title, x: p.x + dx, y: p.y + dy, ...(Object.keys(data).length ? { data } : {}) }
  })
  for (const e of edges) ops.push({ op: 'add_edge', ...e })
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
  /** Who proposes the nodes, for their `origin` (C2.5). With `material` (source passages were sent) a node not marked general is grounded. */
  origin?: { by: NodeOrigin['by']; material: boolean }
  /** Turns the draft's checks into notes (LX27): `CheckNotes` in stream/checks.ts. Without it, checks are left out. */
  notes?: { take(checks: readonly Check[], about: (key: string) => { id: Id; title: string } | undefined): CheckNote[] }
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
  const origin = (grounded: boolean) => (board?.origin ? { origin: { by: board.origin.by, grounded } } : {})
  const placed = new Map<string, { id: Id; title: string }>()
  kept.forEach((n, i) => {
    const id = newId('n')
    placed.set(n.key, { id, title: n.title })
    const data = { ...(n.takeaway ? { takeaway: n.takeaway } : {}), ...origin(!!board?.origin?.material && !n.general) }
    ops.push({ op: 'add_node', id, clusterId: node.clusterId, kind: 'concept', title: n.title, ...belowNode(node, i), ...(Object.keys(data).length ? { data } : {}) })
    ops.push({ op: 'add_edge', id: newId('e'), from: id, to: node.id, ...edge })
  })
  // A check note goes at the end of the row. It is the model's own point, so it is never grounded.
  const about = (k: string) => (k === EXPANDED_KEY ? { id: node.id, title: node.title } : placed.get(k))
  const notes = draft.checks?.length && board?.notes ? board.notes.take(draft.checks, about) : []
  notes.forEach((n, j) => {
    ops.push({ op: 'add_node', id: n.id, clusterId: node.clusterId, kind: 'note', title: n.title, ...belowNode(node, kept.length + j), data: { ...n.data, ...origin(false) } })
    ops.push({ op: 'add_edge', id: newId('e'), from: n.id, to: n.target, label: 'custom', customLabel: CHECK_LABEL })
  })
  return ops
}

/** Where the `i`th new node next to `node` goes: in a row under it, as expand places them. */
export function belowNode(node: GraphNode, i: number): { x: number; y: number } {
  // A node at the world's edge would otherwise push its new neighbors out of bounds.
  return { x: Math.min(node.x + i * CELL_W, LIMITS.world.maxX), y: Math.min(node.y + (node.h ?? NODE_HEIGHT) + ROW_GAP, LIMITS.world.maxY) }
}

/** Most nodes one Markdown import may add. Higher than a model proposal, because the outline is the user's own. */
export const MAX_IMPORT_NODES = 100
/** Bullet levels that get their own node. Deeper bullets are kept in the body of their nearest node. */
export const MAX_IMPORT_DEPTH = 3

export interface MarkdownImport {
  draft: PlaceableDraft
  warnings: string[]
}

/**
 * Headings become boxes and bullets become nodes, with no model call (C1.8).
 * A nested bullet becomes a node linked to its parent by `part of`, down to MAX_IMPORT_DEPTH levels;
 * deeper bullets become a list in that node's body. Headings with no bullets under them add no box.
 */
export function markdownToDraft(markdown: string): MarkdownImport {
  const groups: MapDraft['groups'] = []
  const nodes: PlaceableDraft['nodes'] = []
  const edges: MapDraft['edges'] = []
  const bodies = new Map<string, string[]>()
  // Bullets still open above the current line, outermost first; `key` is the node that holds each one's text.
  let open: { indent: number; key: string | null }[] = []
  let fence = ''
  let dropped = 0

  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.replace(/\t/g, '    ')
    // Lines inside a code block are code, not outline.
    const fenceMark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (fenceMark && fenceMark[0] === fence[0] && fenceMark.length >= fence.length) fence = ''
      continue
    }
    if (fenceMark) {
      fence = fenceMark
      continue
    }

    const heading = /^ {0,3}#{1,6}\s+(.*)$/.exec(line)
    if (heading) {
      const name = plain(heading[1].replace(/(?:^|\s+)#+\s*$/, ''))
      if (name) {
        groups.push({ key: `g${groups.length + 1}`, name: clip(name) })
        open = []
      }
      continue
    }
    // A rule such as "* * *" would otherwise read as a bullet.
    if (/^ {0,3}([-*_])(?: *\1){2,} *$/.test(line)) continue
    const bullet = /^( *)(?:[-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line)
    const title = bullet ? plain(bullet[2].replace(/^\[[ xX]\]\s+/, '')) : ''
    if (!bullet || !title) continue

    // Depth comes from the stack of open bullets, so 2 spaces, 4 spaces and tabs all nest the same way.
    const indent = bullet[1].length
    while (open.length && open[open.length - 1].indent >= indent) open.pop()
    const parent = open[open.length - 1]
    if (open.length >= MAX_IMPORT_DEPTH) {
      const host = parent.key
      if (host) {
        const body = bodies.get(host) ?? []
        body.push(`${'  '.repeat(open.length - MAX_IMPORT_DEPTH)}- ${title}`)
        bodies.set(host, body)
      } else dropped++
      open.push({ indent, key: host })
      continue
    }
    if (nodes.length >= MAX_IMPORT_NODES) {
      dropped++
      open.push({ indent, key: null })
      continue
    }
    if (!groups.length) groups.push({ key: 'g1', name: 'Imported' })
    const key = `n${nodes.length + 1}`
    nodes.push({ key, title: clip(title), group: groups[groups.length - 1].key })
    if (parent?.key) edges.push({ from: key, to: parent.key, label: 'part of' })
    open.push({ indent, key })
  }

  for (const n of nodes) {
    const body = bodies.get(n.key)
    if (body) n.content = clip(body.join('\n'), LIMITS.maxContentLength)
  }
  const warnings = dropped ? [`The import stops at ${MAX_IMPORT_NODES} nodes, so the last ${dropped} bullet ${dropped === 1 ? 'point was' : 'points were'} left out.`] : []
  return { draft: { groups: groups.filter((g) => nodes.some((n) => n.group === g.key)), nodes, edges }, warnings }
}

/** Titles are plain text on the card: keep link text, drop bold and code marks. */
const plain = (s: string) =>
  s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()

export const clip = (s: string, max: number = LIMITS.maxTitleLength) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

/** How far to move a group of rectangles so that all of it is inside the world bounds. */
function intoWorld(rects: Rect[]): { dx: number; dy: number } {
  const { world } = LIMITS
  const shift = (lo: number, hi: number, min: number, max: number) => (lo < min ? min - lo : hi > max ? max - hi : 0)
  return {
    dx: shift(Math.min(...rects.map((r) => r.x)), Math.max(...rects.map((r) => r.x + r.w)), world.minX, world.maxX),
    dy: shift(Math.min(...rects.map((r) => r.y)), Math.max(...rects.map((r) => r.y + r.h)), world.minY, world.maxY),
  }
}

/** Where a new map goes: right of everything on the board. A card counts as 300 wide, or its own width if resized wider. */
export function rightOf(snapshot: BoardSnapshot): number {
  if (!snapshot.clusters.length && !snapshot.nodes.length) return 0
  return Math.max(...snapshot.clusters.map((c) => c.x + c.w), ...snapshot.nodes.map((n) => n.x + Math.max(300, n.w ?? 0))) + 200
}
