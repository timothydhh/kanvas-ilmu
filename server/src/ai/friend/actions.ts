import type { FriendAction } from '../../../../src/shared/ai'
import { ACYCLIC_EDGE_LABELS, type BoardSnapshot, type Id } from '../../../../src/shared/types'
import { normalizeText, queryTerms, searchBoard, type BoardMatch, type SearchOptions } from './search'

/**
 * Find and point (C1.12, Study Friend FR5 and Flow B): turns search matches into the
 * C-3 navigation actions the client applies right away. Pure functions; the Friend
 * engine (C1.11) decides when to call them and phrases the reply.
 */

type Highlight = Extract<FriendAction, { kind: 'highlight' }>

export type FindResult =
  /** One clear answer: fly there. `choices` has up to 3 close candidates for chips, or is empty when the answer is clear. */
  | { status: 'found'; action: FriendAction; match: BoardMatch; choices: BoardMatch[] }
  /** Several nodes match about equally well: glow them, in prerequisite order when they sit on one chain. */
  | { status: 'several'; action: Highlight; matches: BoardMatch[]; choices: BoardMatch[] }
  /** "From X to Y": the prerequisite path between the two, in order. `connected: false` when there is none and only the ends glow. */
  | { status: 'path'; action: Highlight; from: BoardMatch; to: BoardMatch; connected: boolean }
  /** Nothing confident. `terms` are the words searched for, so the Friend can say what is missing and offer to add it. */
  | { status: 'not_found'; action: null; terms: string[]; closest: BoardMatch[] }

export const FIND_LIMITS = {
  /** Below this score a match is a guess, not an answer. A good prefix hit in content alone ("LSTM" in "LSTMs") just clears it. */
  minScore: 0.25,
  /** The match must contain at least this share of the (rarity-weighted) query. */
  minCoverage: 0.5,
  /** Matches within this ratio of the best one count as "several". */
  closeRatio: 0.85,
  /** Matches within this ratio of the best one are offered as chips. */
  choiceRatio: 0.7,
  maxChoices: 3,
  maxHighlight: 8,
} as const

const isConfident = (m: BoardMatch) => m.score >= FIND_LIMITS.minScore && m.coverage >= FIND_LIMITS.minCoverage

export function focusOn(match: BoardMatch): FriendAction {
  return { kind: 'focus', target: match.kind === 'cluster' ? { clusterId: match.id } : { nodeId: match.id } }
}

/** Picks the action for ranked matches (best first, as `searchBoard` returns them). */
export function pointAt(snapshot: BoardSnapshot, matches: readonly BoardMatch[], terms: string[]): FindResult {
  const top = matches[0]
  if (!top || !isConfident(top)) return { status: 'not_found', action: null, terms, closest: matches.slice(0, FIND_LIMITS.maxChoices) }

  const close = matches.filter((m) => isConfident(m) && m.score >= top.score * FIND_LIMITS.closeRatio)
  const closeNodes = close.filter((m) => m.kind === 'node').slice(0, FIND_LIMITS.maxHighlight)
  // A box can't be highlighted, so a box on top always wins a focus.
  if (top.kind === 'node' && closeNodes.length > 1) {
    const order = prerequisiteOrder(snapshot, closeNodes.map((m) => m.id))
    const byId = new Map(closeNodes.map((m) => [m.id, m]))
    const ordered = order ? order.map((id) => byId.get(id) as BoardMatch) : closeNodes
    return {
      status: 'several',
      action: { kind: 'highlight', nodeIds: ordered.map((m) => m.id), ...(order ? { ordered: true } : {}) },
      matches: ordered,
      choices: close.slice(0, FIND_LIMITS.maxChoices),
    }
  }

  const runnersUp = matches.filter((m) => isConfident(m) && m.score >= top.score * FIND_LIMITS.choiceRatio)
  return { status: 'found', action: focusOn(top), match: top, choices: runnersUp.length > 1 ? runnersUp.slice(0, FIND_LIMITS.maxChoices) : [] }
}

// "path from X to Y", "jalur dari X ke Y". Run on normalized text, so no case or accent issues.
const PATH_REQUESTS = [/\bfrom\s+(.+?)\s+(?:to|until|till|through)\s+(.+)$/, /\bdari\s+(.+?)\s+(?:ke|sampai|hingga|menuju)\s+(.+)$/]

/** The two ends of a "from X to Y" request, or null. */
export function parsePathRequest(request: string): { from: string; to: string } | null {
  const text = normalizeText(request).replace(/\s+/g, ' ').trim()
  for (const re of PATH_REQUESTS) {
    const m = re.exec(text)
    if (m && m[1].trim() && m[2].trim()) return { from: m[1].trim(), to: m[2].trim() }
  }
  return null
}

/**
 * Answers a find request: a path between two nodes when it asks for one and both ends
 * are on the board, otherwise the best match or matches for the whole request.
 */
export function findAndPoint(snapshot: BoardSnapshot, request: string, options: SearchOptions = {}): FindResult {
  const ends = parsePathRequest(request)
  if (ends) {
    const [from] = searchBoard(snapshot, ends.from, { limit: 1, kinds: ['node'] }).filter(isConfident)
    const [to] = searchBoard(snapshot, ends.to, { limit: 1, kinds: ['node'] }).filter(isConfident)
    if (from && to && from.id !== to.id) return pathResult(snapshot, from, to)
    // One end is on the board and the other isn't: name the missing one so the Friend can offer to add it.
    if (from && !to) return { status: 'not_found', action: null, terms: queryTerms(ends.to), closest: [from] }
    if (to && !from) return { status: 'not_found', action: null, terms: queryTerms(ends.from), closest: [to] }
  }
  const matches = searchBoard(snapshot, request, { limit: 5, ...options })
  return pointAt(snapshot, matches, queryTerms(request))
}

function pathResult(snapshot: BoardSnapshot, from: BoardMatch, to: BoardMatch): FindResult {
  const adj = orderingAdjacency(snapshot)
  // Either direction: "from Attention to Tokenization" still shows the chain prerequisite first.
  const path = shortestPath(adj, from.id, to.id) ?? shortestPath(adj, to.id, from.id)
  if (!path) return { status: 'path', action: { kind: 'highlight', nodeIds: [from.id, to.id] }, from, to, connected: false }
  return { status: 'path', action: { kind: 'highlight', nodeIds: path, ordered: true }, from, to, connected: true }
}

// ---------------------------------------------------------------- prerequisite order

/** Ordering edges ('prerequisite of', 'blocks'): the ones `ops.ts` keeps acyclic. */
function orderingAdjacency(snapshot: BoardSnapshot): Map<Id, Id[]> {
  const labels: readonly string[] = ACYCLIC_EDGE_LABELS
  const adj = new Map<Id, Id[]>()
  for (const e of snapshot.edges) {
    if (!labels.includes(e.label)) continue
    const list = adj.get(e.from)
    if (list) list.push(e.to)
    else adj.set(e.from, [e.to])
  }
  return adj
}

/** Breadth-first, so the shortest chain; ties follow edge order on the board. */
function shortestPath(adj: Map<Id, Id[]>, from: Id, to: Id): Id[] | null {
  const parent = new Map<Id, Id | null>([[from, null]])
  const queue = [from]
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    if (id === to) {
      const path: Id[] = []
      for (let cur: Id | null = id; cur !== null; cur = parent.get(cur) ?? null) path.push(cur)
      return path.reverse()
    }
    for (const next of adj.get(id) ?? []) {
      if (parent.has(next)) continue
      parent.set(next, id)
      queue.push(next)
    }
  }
  return null
}

/**
 * The nodes sorted so each one is a (direct or indirect) prerequisite of the next,
 * or null when they don't all sit on one chain.
 */
export function prerequisiteOrder(snapshot: BoardSnapshot, nodeIds: readonly Id[]): Id[] | null {
  if (nodeIds.length < 2) return null
  const adj = orderingAdjacency(snapshot)
  const members = new Set(nodeIds)
  const reaches = new Map<Id, Set<Id>>()
  for (const id of members) {
    const seen = new Set<Id>([id])
    const found = new Set<Id>()
    const stack = [id]
    while (stack.length) {
      for (const next of adj.get(stack.pop() as Id) ?? []) {
        if (seen.has(next)) continue
        seen.add(next)
        if (members.has(next)) found.add(next)
        stack.push(next)
      }
    }
    reaches.set(id, found)
  }
  // On a chain the first node reaches all the others, the next one all but one, and so on.
  const sorted = [...members].sort((a, b) => (reaches.get(b)?.size ?? 0) - (reaches.get(a)?.size ?? 0))
  for (let i = 0; i + 1 < sorted.length; i++) if (!reaches.get(sorted[i])?.has(sorted[i + 1])) return null
  return sorted
}
