import { LIMITS } from '../../../src/shared/ops'
import { ACYCLIC_EDGE_LABELS, type BoardSnapshot, type EdgeLabel, type Id } from '../../../src/shared/types'
import { clip, DRAFT_EDGE_LABELS, MAX_DRAFT_NODES, type MapDraft } from './draft'

/** Where the proposal will land, so the repair can check it against what is already there. */
export interface RepairContext {
  snapshot: BoardSnapshot
  /** A node whose title is already on a card in this box becomes that card instead of a copy. */
  targetClusterId?: Id
}

export interface RepairedDraft {
  /** New nodes only, without `parent`. Edge ends are new node keys or keys in `existing`. */
  draft: MapDraft
  /** Model keys that stand for cards already on the board. */
  existing: Map<string, Id>
  /** One short line per kind of fix, for the stream. */
  warnings: string[]
}

type Link = MapDraft['edges'][number]

// Ordering labels come from C-1 and must never loop (checkBatch). `part of` loops are not invalid, but a whole can't be part of its own part.
const LOOP_FREE: readonly (readonly EdgeLabel[])[] = [ACYCLIC_EDGE_LABELS, ['part of']]
const ALLOWED = new Set<EdgeLabel>(DRAFT_EDGE_LABELS)

const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * PRD §8.3 step 4. Turns any schema-valid outline into one whose batch passes `checkBatch`:
 * duplicate titles merge into the first, titles already in the target box reuse that card, nodes past the
 * board limit are left out, each `parent` becomes a `part of` link, and links that use a label the map
 * doesn't offer, point nowhere, repeat a link in the draft or on the board, or close a loop are dropped.
 * Links are checked in order (parent links, then edges as listed), so in a loop the link that closes it goes.
 */
export function repairDraft(input: MapDraft, ctx: RepairContext): RepairedDraft {
  const { snapshot } = ctx
  const dropped = { duplicates: 0, reused: 0, overLimit: 0, labels: 0, unlinked: 0, onBoard: 0, loops: 0 }

  // The first group with a key wins, so a repeated key can't put one node in two boxes.
  const groups: MapDraft['groups'] = []
  for (const g of input.groups) if (!groups.some((k) => k.key === g.key)) groups.push({ key: g.key, name: clip(oneLine(g.name)) })

  const cards = new Map<string, Id>()
  if (ctx.targetClusterId) {
    for (const n of snapshot.nodes) if (n.clusterId === ctx.targetClusterId && !cards.has(normalize(n.title))) cards.set(normalize(n.title), n.id)
  }
  const room = Math.max(0, Math.min(MAX_DRAFT_NODES, LIMITS.maxNodesPerBoard - snapshot.nodes.length))

  // Every model key that survives points at the key that holds its node: itself, or the first node with its title.
  const alias = new Map<string, string>()
  const byTitle = new Map<string, string>()
  const existing = new Map<string, Id>()
  const nodes: MapDraft['nodes'] = []
  for (const n of input.nodes) {
    if (alias.has(n.key)) {
      dropped.duplicates++
      continue
    }
    const title = clip(oneLine(n.title))
    const t = normalize(title)
    const first = byTitle.get(t)
    if (first !== undefined) {
      alias.set(n.key, first)
      dropped.duplicates++
      continue
    }
    const card = cards.get(t)
    if (card === undefined && nodes.length >= room) {
      dropped.overLimit++
      continue
    }
    alias.set(n.key, n.key)
    byTitle.set(t, n.key)
    if (card !== undefined) {
      existing.set(n.key, card)
      dropped.reused++
      continue
    }
    const takeaway = n.takeaway === undefined ? '' : clip(n.takeaway.trim(), LIMITS.maxTakeawayLength)
    nodes.push({ key: n.key, title, ...(takeaway ? { takeaway } : {}), ...(n.group !== undefined ? { group: n.group } : {}) })
  }

  // Draft keys and board ids share no namespace, so graph ends are prefixed.
  const end = (key: string): string | undefined => {
    const k = alias.get(key)
    if (k === undefined) return undefined
    const id = existing.get(k)
    return id === undefined ? `new:${k}` : `board:${id}`
  }
  const identity = (from: string, to: string, label: EdgeLabel) => (label === 'contrasts with' && to < from ? `${to}|${from}|${label}` : `${from}|${to}|${label}`)
  const onBoard = new Set(snapshot.edges.map((e) => identity(`board:${e.from}`, `board:${e.to}`, e.label)))
  const graphs = LOOP_FREE.map((labels) => ({ labels, next: new Map<string, string[]>() }))
  const arc = (next: Map<string, string[]>, from: string, to: string) => {
    const list = next.get(from)
    if (list) list.push(to)
    else next.set(from, [to])
  }
  for (const e of snapshot.edges) for (const g of graphs) if (g.labels.includes(e.label)) arc(g.next, `board:${e.from}`, `board:${e.to}`)

  // Parent links go first: the outline's nesting is worth more than a loose link that contradicts it.
  const links: Link[] = [...input.nodes.flatMap((n): Link[] => (n.parent === undefined ? [] : [{ from: n.key, to: n.parent, label: 'part of' }])), ...input.edges]
  const seen = new Set<string>()
  const edges: Link[] = []
  for (const l of links) {
    if (!ALLOWED.has(l.label)) {
      dropped.labels++
      continue
    }
    const from = end(l.from)
    const to = end(l.to)
    if (!from || !to || from === to) {
      dropped.unlinked++
      continue
    }
    const id = identity(from, to, l.label)
    if (onBoard.has(id)) {
      dropped.onBoard++
      continue
    }
    if (seen.has(id)) {
      dropped.unlinked++
      continue
    }
    const graph = graphs.find((g) => g.labels.includes(l.label))
    if (graph && reaches(graph.next, to, from)) {
      dropped.loops++
      continue
    }
    seen.add(id)
    if (graph) arc(graph.next, from, to)
    edges.push({ from: alias.get(l.from)!, to: alias.get(l.to)!, label: l.label })
  }

  const { duplicates, reused, overLimit, labels, unlinked, onBoard: repeats, loops } = dropped
  const warnings: string[] = []
  if (duplicates) warnings.push(`Removed ${plural(duplicates, 'duplicate node', 'duplicate nodes')}.`)
  if (reused) warnings.push(`${plural(reused, 'node was', 'nodes were')} already in this box, so the proposal links to the existing ${reused === 1 ? 'card' : 'cards'} instead.`)
  if (overLimit) warnings.push(`The board is near its ${LIMITS.maxNodesPerBoard}-node limit, so ${plural(overLimit, 'node was', 'nodes were')} left out.`)
  if (labels) warnings.push(`Removed ${plural(labels, 'link', 'links')} with a label the map does not use.`)
  if (unlinked) warnings.push(`Removed ${plural(unlinked, 'link', 'links')} that repeated or pointed at nothing.`)
  if (repeats) warnings.push(`Removed ${plural(repeats, 'link', 'links')} already on the board.`)
  if (loops) warnings.push(`Removed ${plural(loops, 'link', 'links')} that would have made a loop, such as A before B before A.`)
  return { draft: { groups, nodes, edges }, existing, warnings }
}

/** Whether `goal` can be reached from `start`. Breadth-first, so deep chains can't overflow the stack. */
function reaches(next: ReadonlyMap<string, string[]>, start: string, goal: string): boolean {
  const seen = new Set([start])
  const queue = [start]
  for (let i = 0; i < queue.length; i++) {
    if (queue[i] === goal) return true
    for (const n of next.get(queue[i]) ?? []) {
      if (!seen.has(n)) {
        seen.add(n)
        queue.push(n)
      }
    }
  }
  return false
}
