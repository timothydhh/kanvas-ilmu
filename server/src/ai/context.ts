import type { BoardSnapshot, EdgeLabel, GraphEdge, GraphNode, Id } from '../../../src/shared/types'

/** A passage from the user's material. Extraction (C1.2) will supply these; until then nobody passes any. */
export interface ContextChunk {
  /** 1-based page or slide number. */
  page?: number
  text: string
}

export interface NodeContextOptions {
  /** Most characters in the result. */
  budget?: number
  /** Source passages, added last and only as far as the budget allows. */
  chunks?: readonly ContextChunk[]
}

export const DEFAULT_CONTEXT_BUDGET = 6000

// Caps per section, so a node with many links still leaves room for its box and surroundings.
const MAX_LINKS = 24
const MAX_SECOND_HOP = 16
const MAX_SIBLINGS = 30
const MAX_NEARBY = 10
const SUMMARY_SIZE = 5
const ITEM_CHARS = 120
const TAKEAWAY_CHARS = 300
const CONTENT_CHARS = 400
const CHUNK_CHARS = 800
// Less than this of a passage is noise, so a cut passage must keep at least this much.
const MIN_PARTIAL_CHUNK = 120

// Lower comes first. `into` is a link pointing at the node, `out` one leaving it.
// Direct prerequisites and parts lead: they say most about what the node needs and holds.
const RANK: Record<EdgeLabel, { into: number; out: number }> = {
  'prerequisite of': { into: 0, out: 3 },
  blocks: { into: 0, out: 3 },
  'part of': { into: 1, out: 2 },
  'used in': { into: 4, out: 4 },
  'example of': { into: 5, out: 5 },
  'contrasts with': { into: 6, out: 6 },
  custom: { into: 7, out: 7 },
}

/** Compares titles the way duplicate checks do: case and spacing don't count. */
export const titleKey = (title: string) => title.trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * What the model sees around one node (C1.1 context builder, used by expand in C1.7). No model call.
 * Sections in priority order: the node, its box and box summary, links one hop away (prerequisites and parts first),
 * the rest of the box, links two hops away, the closest other nodes on the board, then source passages.
 * The result never exceeds the budget: once a line doesn't fit, nothing after it goes in, so a later section
 * never pushes out an earlier one. Orders depend on the board's content, not its array order, so the same
 * board always gives the same text. Returns null when the node is not on the board.
 */
export function buildNodeContext(snapshot: BoardSnapshot, nodeId: Id, options: NodeContextOptions = {}): string | null {
  const byId = new Map(snapshot.nodes.map((n) => [n.id, n]))
  const node = byId.get(nodeId)
  if (!node) return null
  const boxes = new Map(snapshot.clusters.map((c) => [c.id, c]))
  const box = node.clusterId ? boxes.get(node.clusterId) : undefined
  /** Names another node's box, when it differs from this node's. */
  const inBox = (n: GraphNode) => {
    const name = n.clusterId && n.clusterId !== node.clusterId ? boxes.get(n.clusterId)?.name : undefined
    return name ? ` (in ${item(name)})` : ''
  }
  const out = new Lines(options.budget ?? DEFAULT_CONTEXT_BUDGET)
  const mentioned = new Set<Id>([node.id])

  // The node line is cut to fit, so even a tiny budget says which node this is.
  out.add(clip(`Node: ${one(node.title)}`, out.room))
  if (node.type) out.add(`Type: ${item(node.type)}`)
  if (node.takeaway) out.add(`Takeaway: ${clip(one(node.takeaway), TAKEAWAY_CHARS)}`)
  if (node.content) out.add(`Content: ${clip(one(node.content), CONTENT_CHARS)}`)

  const members = box ? snapshot.nodes.filter((n) => n.clusterId === box.id && n.id !== node.id) : []
  if (box) {
    out.add(`Box: ${item(box.name)}`)
    // A summary made from titles alone: the box's most linked nodes, which are usually its main ideas.
    const degree = new Map<Id, number>()
    for (const e of snapshot.edges) for (const id of [e.from, e.to]) degree.set(id, (degree.get(id) ?? 0) + 1)
    const main = [...members].sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || byTitle(a, b)).slice(0, SUMMARY_SIZE)
    const count = members.length + 1
    const summary = `Box summary: ${count} ${count === 1 ? 'node' : 'nodes'}${main.length ? `; most linked: ${main.map((n) => item(n.title)).join('; ')}` : ''}`
    if (out.add(summary)) for (const n of main) mentioned.add(n.id)
  } else {
    out.add('Box: none (a loose node on the canvas)')
  }

  const first = ranked(snapshot.edges.filter((e) => e.from !== e.to && (e.from === node.id || e.to === node.id)), node.id, byId)
  const shown = first.slice(0, MAX_LINKS)
  out.section(
    `Links (${first.length}):`,
    shown.map(({ edge, other }) => {
      const [from, to] = edge.from === node.id ? ['this node', item(other.title)] : [item(other.title), 'this node']
      return `- [${labelOf(edge)}] ${from} -> ${to}${inBox(other)}`
    }),
  )
  for (const { other } of shown) mentioned.add(other.id)

  const siblings = members.filter((n) => !mentioned.has(n.id)).sort(byDistance(node)).slice(0, MAX_SIBLINGS)
  out.section('Other nodes in this box:', siblings.map((n) => `- ${item(n.title)}`))
  for (const n of siblings) mentioned.add(n.id)

  // Two hops: links from each shown neighbour to a node not linked to this one, in the order the neighbours were shown.
  const near = new Set<Id>([node.id, ...first.map((l) => l.other.id)])
  // Each such edge has exactly one end among the neighbours, so no edge is listed twice.
  const second: string[] = []
  for (const { other: via } of shown) {
    if (second.length >= MAX_SECOND_HOP) break
    const onward = snapshot.edges.filter((e) => (e.from === via.id && !near.has(e.to)) || (e.to === via.id && !near.has(e.from)))
    for (const { edge, other } of ranked(onward, via.id, byId).slice(0, MAX_SECOND_HOP - second.length)) {
      const [from, to] = edge.from === via.id ? [via, other] : [other, via]
      second.push(`- [${labelOf(edge)}] ${item(from.title)} -> ${item(to.title)}`)
      mentioned.add(other.id)
    }
  }
  out.section('Two links away:', second)

  const nearby = snapshot.nodes.filter((n) => !mentioned.has(n.id) && (!box || n.clusterId !== box.id)).sort(byDistance(node)).slice(0, MAX_NEARBY)
  out.section('Elsewhere on the board, closest first:', nearby.map((n) => `- ${item(n.title)}${inBox(n)}`))

  out.section(
    'Source passages:',
    (options.chunks ?? []).map((c) => clip(`- ${c.page !== undefined ? `p. ${c.page}: ` : ''}${one(c.text)}`, CHUNK_CHARS)),
    MIN_PARTIAL_CHUNK,
  )
  return out.text()
}

/**
 * Normalized titles of the node, the nodes linked to it, and the other nodes in its box: the titles a new
 * suggestion for this node must not repeat. Empty when the node is not on the board.
 */
export function nearbyTitleKeys(snapshot: BoardSnapshot, nodeId: Id): Set<string> {
  const node = snapshot.nodes.find((n) => n.id === nodeId)
  if (!node) return new Set()
  const ids = new Set<Id>([node.id])
  for (const e of snapshot.edges) {
    if (e.from === node.id) ids.add(e.to)
    if (e.to === node.id) ids.add(e.from)
  }
  return new Set(snapshot.nodes.filter((n) => ids.has(n.id) || (node.clusterId !== null && n.clusterId === node.clusterId)).map((n) => titleKey(n.title)))
}

/** Keeps the items whose title is new next to the node, and the first of any that repeat each other. */
export function dropKnownTitles<T extends { title: string }>(items: readonly T[], snapshot: BoardSnapshot, nodeId: Id): { kept: T[]; dropped: number } {
  const taken = nearbyTitleKeys(snapshot, nodeId)
  const kept: T[] = []
  for (const it of items) {
    const key = titleKey(it.title)
    if (taken.has(key)) continue
    taken.add(key)
    kept.push(it)
  }
  return { kept, dropped: items.length - kept.length }
}

interface Link {
  edge: GraphEdge
  other: GraphNode
}

/** Links from `center`, most important first; ties go by title, then id, so array order never matters. */
function ranked(edges: readonly GraphEdge[], center: Id, byId: ReadonlyMap<Id, GraphNode>): Link[] {
  const links: (Link & { rank: number })[] = []
  for (const edge of edges) {
    const other = byId.get(edge.from === center ? edge.to : edge.from)
    if (!other) continue
    links.push({ edge, other, rank: edge.to === center ? RANK[edge.label].into : RANK[edge.label].out })
  }
  return links.sort((a, b) => a.rank - b.rank || byTitle(a.other, b.other) || cmp(a.edge.id, b.edge.id))
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const byTitle = (a: GraphNode, b: GraphNode) => cmp(titleKey(a.title), titleKey(b.title)) || cmp(a.id, b.id)
const byDistance = (from: GraphNode) => (a: GraphNode, b: GraphNode) =>
  Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y) || byTitle(a, b)

const labelOf = (e: GraphEdge) => (e.label === 'custom' ? item(e.customLabel ?? 'custom') : e.label)

/** Board text on one line, so a title can never start a line that reads like one of ours. */
const one = (s: string) => s.replace(/\s+/g, ' ').trim()
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s)
const item = (s: string) => clip(one(s), ITEM_CHARS)

/** Lines under a character budget, in strict priority order. */
class Lines {
  private readonly out: string[] = []
  private used = 0
  private full = false

  constructor(private readonly budget: number) {}

  /** Characters the next line may have, after its newline. */
  get room(): number {
    return this.budget - this.used - (this.out.length ? 1 : 0)
  }

  /** Adds the line if it fits. After the first one that doesn't, nothing more goes in. */
  add(line: string): boolean {
    if (this.full || line.length > this.room) {
      this.full = true
      return false
    }
    this.used += line.length + (this.out.length ? 1 : 0)
    this.out.push(line)
    return true
  }

  /**
   * A header with its items. The header only goes in if its first item fits too.
   * With `cut`, the item that doesn't fit is shortened to the room left, if that leaves at least `cut` characters.
   */
  section(header: string, items: readonly string[], cut = Infinity) {
    if (this.full || !items.length) return
    if (this.room - header.length - 1 < Math.min(items[0].length, cut)) {
      this.full = true
      return
    }
    this.add(header)
    for (const line of items) {
      if (line.length <= this.room) {
        this.add(line)
        continue
      }
      if (this.room >= cut) this.add(clip(line, this.room))
      this.full = true
      return
    }
  }

  text(): string {
    return this.out.join('\n')
  }
}
