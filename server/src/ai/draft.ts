import { z } from 'zod'
import type { ExpandMode } from '../../../src/shared/ai'
import { layoutBoard } from '../../../src/shared/layout'
import { LIMITS, type Op } from '../../../src/shared/ops'
import type { BoardSnapshot, ClusterTheme, EdgeLabel, GraphNode, Id } from '../../../src/shared/types'
import { dropKnownTitles } from './context'
import { MAX_SOURCES_PER_NODE, sourcesOf, type Grounding } from './ground'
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
  nodes: z
    .array(
      z.strictObject({
        key,
        title,
        takeaway: takeaway.optional(),
        group: key.optional(),
        // Any integer passes here; grounding drops pages the model wasn't shown, so a wrong page can't fail the whole map.
        // Described before .optional(): a description on the wrapper is lost when the schema is sent.
        pages: z
          .array(z.number().int())
          .max(20)
          .describe(`Numbers from the [page N] or [slide N] markers where this idea appears, most relevant first, at most ${MAX_SOURCES_PER_NODE}.`)
          .optional(),
      }),
    )
    .min(1)
    .max(MAX_DRAFT_NODES),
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

const THEMES: ClusterTheme[] = ['emerald', 'amber', 'indigo', 'teal']
// Expanded nodes sit in a row under the node they came from; whole maps go through layoutBoard.
const CELL_W = 340
const CELL_H = 160

/** A draft whose nodes may carry body text. Markdown import fills `content`; the model never does. */
export type PlaceableDraft = Omit<MapDraft, 'nodes'> & { nodes: (MapDraft['nodes'][number] & { content?: string })[] }

// These labels point from the detail to the whole, so layout flips them to put the whole on top.
const UPWARD: ReadonlySet<EdgeLabel> = new Set<EdgeLabel>(['part of', 'example of'])

export interface PlaceMapOptions {
  snapshot: BoardSnapshot
  newId: (prefix: string) => Id
  anchor?: { x: number; y: number }
  /** Put every node in this existing box instead of creating boxes. */
  targetClusterId?: Id
  /** The map came from a file: every node gets `sources` (C1.6). */
  grounding?: Grounding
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
  const ids = new Map<string, Id>()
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
      edges: edges.map((e) => (UPWARD.has(e.label) ? { from: e.to, to: e.from } : e)),
    },
    { origin: target ? { x: target.x, y: target.y + target.h } : (o.anchor ?? { x: rightOf(o.snapshot), y: 0 }) },
  )

  const ops: Op[] = order.map((item): Op => {
    if ('box' in item) {
      const r = layout.clusters.get(item.box.id)!
      return { op: 'add_cluster', ...item.box, x: r.x, y: r.y, w: r.w, h: r.h }
    }
    const { node } = item
    const p = layout.nodes.get(item.id)!
    const data = {
      ...(node.takeaway ? { takeaway: node.takeaway } : {}),
      ...(node.content ? { content: node.content } : {}),
      ...(o.grounding ? { sources: sourcesOf(o.grounding, node.key) } : {}),
    }
    return { op: 'add_node', id: item.id, clusterId: item.clusterId, kind: 'concept', title: node.title, x: p.x, y: p.y, ...(Object.keys(data).length ? { data } : {}) }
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

const clip = (s: string, max: number = LIMITS.maxTitleLength) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

function rightOf(snapshot: BoardSnapshot): number {
  if (!snapshot.clusters.length && !snapshot.nodes.length) return 0
  return Math.max(...snapshot.clusters.map((c) => c.x + c.w), ...snapshot.nodes.map((n) => n.x + 300)) + 200
}
