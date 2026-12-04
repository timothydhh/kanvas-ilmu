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
type DraftNode = MapDraft['nodes'][number]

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
  const repair = new DraftRepair(ctx)
  // The first group with a key wins, so a repeated key can't put one node in two boxes.
  const groups: MapDraft['groups'] = []
  for (const g of input.groups) if (!groups.some((k) => k.key === g.key)) groups.push({ key: g.key, name: clip(oneLine(g.name)) })
  const nodes = input.nodes.flatMap((n) => repair.node(n) ?? [])
  // Parent links go first: the outline's nesting is worth more than a loose link that contradicts it.
  const edges = repair.links([...parentLinks(input.nodes), ...input.edges])
  return { draft: { groups, nodes, edges }, existing: repair.existing, warnings: repair.finish() }
}

/** Each node's `parent` as a `part of` link from the node. */
export function parentLinks(nodes: readonly { key: string; parent?: string }[]): Link[] {
  return nodes.flatMap((n): Link[] => (n.parent === undefined ? [] : [{ from: n.key, to: n.parent, label: 'part of' }]))
}

export interface DraftRepairOptions {
  /** A link to a key not seen yet waits for it instead of being dropped, for outlines that arrive in pieces (C1.5). */
  waitForLaterNodes?: boolean
}

/**
 * `repairDraft`'s rules one piece at a time, so a streamed outline is repaired box by box (C1.5).
 * Feed nodes and links in the order they arrive. Decisions never change later, so what was sent stays valid.
 */
export class DraftRepair {
  /** Model keys that stand for cards already on the board. */
  readonly existing = new Map<string, Id>()
  private readonly dropped = { duplicates: 0, reused: 0, overLimit: 0, labels: 0, unlinked: 0, onBoard: 0, loops: 0 }
  private readonly cards = new Map<string, Id>()
  private readonly room: number
  // Every model key that survives points at the key that holds its node: itself, or the first node with its title.
  private readonly alias = new Map<string, string>()
  private readonly byTitle = new Map<string, string>()
  private readonly onBoard: Set<string>
  private readonly graphs = LOOP_FREE.map((labels) => ({ labels, next: new Map<string, string[]>() }))
  private readonly seen = new Set<string>()
  private waiting: Link[] = []
  private added = 0

  constructor(
    ctx: RepairContext,
    private readonly options: DraftRepairOptions = {},
  ) {
    const { snapshot } = ctx
    if (ctx.targetClusterId) {
      for (const n of snapshot.nodes) if (n.clusterId === ctx.targetClusterId && !this.cards.has(normalize(n.title))) this.cards.set(normalize(n.title), n.id)
    }
    this.room = Math.max(0, Math.min(MAX_DRAFT_NODES, LIMITS.maxNodesPerBoard - snapshot.nodes.length))
    this.onBoard = new Set(snapshot.edges.map((e) => identity(`board:${e.from}`, `board:${e.to}`, e.label)))
    for (const e of snapshot.edges) for (const g of this.graphs) if (g.labels.includes(e.label)) arc(g.next, `board:${e.from}`, `board:${e.to}`)
  }

  /** The node as it goes on the board, without `parent`; null when it merged into another, reuses a card or is left out. */
  node(n: DraftNode): DraftNode | null {
    if (this.alias.has(n.key)) {
      this.dropped.duplicates++
      return null
    }
    const title = clip(oneLine(n.title))
    const t = normalize(title)
    const first = this.byTitle.get(t)
    if (first !== undefined) {
      this.alias.set(n.key, first)
      this.dropped.duplicates++
      return null
    }
    const card = this.cards.get(t)
    if (card === undefined && this.added >= this.room) {
      this.dropped.overLimit++
      return null
    }
    this.alias.set(n.key, n.key)
    this.byTitle.set(t, n.key)
    if (card !== undefined) {
      this.existing.set(n.key, card)
      this.dropped.reused++
      return null
    }
    this.added++
    const takeaway = n.takeaway === undefined ? '' : clip(n.takeaway.trim(), LIMITS.maxTakeawayLength)
    return { key: n.key, title, ...(takeaway ? { takeaway } : {}), ...(n.group !== undefined ? { group: n.group } : {}) }
  }

  /**
   * The links that pass, with ends rewritten to the keys that hold their nodes (keys in `existing` stand for cards).
   * When waiting for later nodes, links that were waiting go first, in the order they came.
   */
  links(input: readonly Link[]): Link[] {
    const out: Link[] = []
    const queue = this.options.waitForLaterNodes ? [...this.waiting, ...input] : input
    this.waiting = []
    for (const l of queue) {
      if (!ALLOWED.has(l.label)) {
        this.dropped.labels++
        continue
      }
      if (this.options.waitForLaterNodes && (!this.alias.has(l.from) || !this.alias.has(l.to))) {
        this.waiting.push(l)
        continue
      }
      const from = this.end(l.from)
      const to = this.end(l.to)
      if (!from || !to || from === to) {
        this.dropped.unlinked++
        continue
      }
      const id = identity(from, to, l.label)
      if (this.onBoard.has(id)) {
        this.dropped.onBoard++
        continue
      }
      if (this.seen.has(id)) {
        this.dropped.unlinked++
        continue
      }
      const graph = this.graphs.find((g) => g.labels.includes(l.label))
      if (graph && reaches(graph.next, to, from)) {
        this.dropped.loops++
        continue
      }
      this.seen.add(id)
      if (graph) arc(graph.next, from, to)
      out.push({ from: this.alias.get(l.from)!, to: this.alias.get(l.to)!, label: l.label })
    }
    return out
  }

  /** Takes room for a node the outline did not list, such as a check note (LX27). False when the proposal is full. */
  reserve(): boolean {
    if (this.added >= this.room) return false
    this.added++
    return true
  }

  /** The key that holds this key's node: itself, or the first node with its title. Undefined if it was left out. */
  holder(key: string): string | undefined {
    return this.alias.get(key)
  }

  /** Drops links still waiting for a node that never came, and returns one short line per kind of fix. */
  finish(): string[] {
    this.dropped.unlinked += this.waiting.length
    this.waiting = []
    const { duplicates, reused, overLimit, labels, unlinked, onBoard: repeats, loops } = this.dropped
    const warnings: string[] = []
    if (duplicates) warnings.push(`Removed ${plural(duplicates, 'duplicate node', 'duplicate nodes')}.`)
    if (reused) warnings.push(`${plural(reused, 'node was', 'nodes were')} already in this box, so the proposal links to the existing ${reused === 1 ? 'card' : 'cards'} instead.`)
    if (overLimit) warnings.push(`The board is near its ${LIMITS.maxNodesPerBoard}-node limit, so ${plural(overLimit, 'node was', 'nodes were')} left out.`)
    if (labels) warnings.push(`Removed ${plural(labels, 'link', 'links')} with a label the map does not use.`)
    if (unlinked) warnings.push(`Removed ${plural(unlinked, 'link', 'links')} that repeated or pointed at nothing.`)
    if (repeats) warnings.push(`Removed ${plural(repeats, 'link', 'links')} already on the board.`)
    if (loops) warnings.push(`Removed ${plural(loops, 'link', 'links')} that would have made a loop, such as A before B before A.`)
    return warnings
  }

  // Draft keys and board ids share no namespace, so graph ends are prefixed.
  private end(key: string): string | undefined {
    const k = this.alias.get(key)
    if (k === undefined) return undefined
    const id = this.existing.get(k)
    return id === undefined ? `new:${k}` : `board:${id}`
  }
}

const identity = (from: string, to: string, label: EdgeLabel) => (label === 'contrasts with' && to < from ? `${to}|${from}|${label}` : `${from}|${to}|${label}`)

function arc(next: Map<string, string[]>, from: string, to: string) {
  const list = next.get(from)
  if (list) list.push(to)
  else next.set(from, [to])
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
