import type { AiStreamEvent } from '../../../../src/shared/ai'
import { checkBatch, LIMITS, type Op, type OpBatch } from '../../../../src/shared/ops'
import type { BoardSnapshot, GraphNode, Id } from '../../../../src/shared/types'
import { answerSources } from '../check/sources'
import { dropKnownTitles, titleKey } from '../context'
import { belowNode } from '../draft'
import { FIND_LIMITS } from '../friend/actions'
import { searchBoard, type BoardMatch } from '../friend/search'
import type { StructuredRequest } from '../model'
import type { AiBoard } from '../ports'
import { MAX_CARDS, TERM_SYSTEM, TermAnswerSchema, termMessages, type TermAnswer, type TermRequest } from './prompt'

/** `related` answers from the board alone when search finds `enough` nodes, and highlights at most `max`. */
export const RELATED = { enough: 2, max: 5 } as const

const STALE = 'The board changed since you asked; this proposal is based on the latest version.'

export interface TermDeps {
  /** One structured model call, retried once on unusable output. `warnings` says when it was retried. */
  generate: (call: StructuredRequest<TermAnswer>) => Promise<{ value: TermAnswer; warnings: string[] }>
  newId: (prefix: string) => Id
  /** The job's proposal holding these ops, for `checkBatch`. */
  batchOf: (ops: Op[]) => OpBatch
  /** Ops per `ops` event. */
  chunkSize: number
  signal?: AbortSignal
}

/**
 * Answers a term selected in a brief (LX10), after the `job` event: the message, a highlight for `related`, then any
 * proposal. Returns the proposal, or null when nothing is worth keeping. A suggestion that fails `checkBatch` is left
 * out rather than failing the job, because the answer the student asked for stands without it.
 */
export async function* explainTerm(request: TermRequest, board: AiBoard, deps: TermDeps): AsyncGenerator<AiStreamEvent, OpBatch | null> {
  const { snapshot } = board
  // prepareJob refuses a node that is not on the board.
  const node = snapshot.nodes.find((n) => n.id === request.nodeId) as GraphNode
  const warnings: string[] = []
  const found = request.action === 'related' ? relatedOnBoard(snapshot, node.id, request.term) : []
  const named = found.length ? `Related on your board: ${found.map((m) => m.title).join(', ')}.` : ''

  let text = named
  let cards: TermAnswer['cards'] = []
  // Enough related nodes on the board answer `related` without a model call.
  if (request.action !== 'related' || found.length < RELATED.enough) {
    const messages = termMessages(snapshot, node, request, found.map((m) => m.title))
    const res = await deps.generate({ task: 'term', system: TERM_SYSTEM, messages, schema: TermAnswerSchema, signal: deps.signal })
    warnings.push(...res.warnings)
    text = named ? `${named}\n\n${res.value.answer}` : res.value.answer
    cards = res.value.cards.slice(0, request.action === 'related' ? MAX_CARDS : 1)
  }
  deps.signal?.throwIfAborted()

  const messageId = deps.newId('msg')
  // One delta: structured output arrives whole, so splitting it would only fake typing.
  yield { type: 'message_start', messageId }
  yield { type: 'message_delta', messageId, text }
  yield { type: 'message_end', messageId }
  // The node asked about and the related ones named, each with the pages it cites (U14).
  yield { type: 'sources', messageId, sources: answerSources({ snapshot, message: request.term, reply: text, about: [node.id, ...found.map((m) => m.id)] }) }
  if (found.length) yield { type: 'action', action: { kind: 'highlight', nodeIds: found.map((m) => m.id) } }

  const ops = termProposal(snapshot, node, request, cards, deps)
  if (ops.length && request.baseVersion < board.version) warnings.push(STALE)
  for (const message of warnings) yield { type: 'warning', message }
  if (!ops.length) return null
  for (let i = 0; i < ops.length; i += deps.chunkSize) {
    deps.signal?.throwIfAborted()
    yield { type: 'ops', ops: ops.slice(i, i + deps.chunkSize) }
  }
  return deps.batchOf(ops)
}

/** Nodes other than `nodeId` that search confidently finds for the term, best first. */
export function relatedOnBoard(snapshot: BoardSnapshot, nodeId: Id, term: string): BoardMatch[] {
  // Search scores every query word against the board's words, so a long selection searches by its start only.
  return searchBoard(snapshot, term.slice(0, LIMITS.maxTitleLength), { kinds: ['node'], limit: RELATED.max + 1 })
    .filter((m) => m.id !== nodeId && confident(m))
    .slice(0, RELATED.max)
}

/** The node a typed name stands for: one titled exactly so, else the best confident search match on a title. */
export function titleOnBoard(snapshot: BoardSnapshot, name: string): GraphNode | undefined {
  const exact = snapshot.nodes.find((n) => titleKey(n.title) === titleKey(name))
  if (exact) return exact
  const [top] = searchBoard(snapshot, name, { kinds: ['node'], limit: 1 })
  return top && confident(top) && top.matchedIn.includes('title') ? snapshot.nodes.find((n) => n.id === top.id) : undefined
}

// The bar Friend's find uses for "this is the one" (C1.12).
const confident = (m: BoardMatch) => m.score >= FIND_LIMITS.minScore && m.coverage >= FIND_LIMITS.minCoverage

/**
 * The cards as ops under the node, each linked to it by its label, and for `compare` a `contrasts with` link from
 * the term's node to the other term's node when that one is on the board. A card titled like a node near this one
 * is dropped (`dropKnownTitles`); one titled like a node elsewhere links that node instead of repeating its title.
 * Nothing is linked twice. Ids come from `newId`, positions from `belowNode`: the model chooses neither.
 */
export function termProposal(
  snapshot: BoardSnapshot,
  node: GraphNode,
  request: TermRequest,
  cards: TermAnswer['cards'],
  o: Pick<TermDeps, 'newId' | 'batchOf'>,
): Op[] {
  const ops: Op[] = []
  // Each piece joins only if the proposal with it still passes, e.g. not a prerequisite link that closes a cycle.
  const add = (piece: Op[]) => {
    const ok = checkBatch(snapshot, o.batchOf([...ops, ...piece])).ok
    if (ok) ops.push(...piece)
    return ok
  }
  const byTitle = new Map<string, GraphNode>()
  for (const n of snapshot.nodes) if (!byTitle.has(titleKey(n.title))) byTitle.set(titleKey(n.title), n)
  const linked = (a: Id, b: Id) =>
    [...snapshot.edges, ...ops.flatMap((op) => (op.op === 'add_edge' ? [op] : []))].some((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a))

  // The card's node on the board or in the proposal, for compare's link.
  const nodeFor = new Map<string, Id>()
  let placed = 0
  for (const card of dropKnownTitles(cards, snapshot, node.id).kept) {
    const existing = byTitle.get(titleKey(card.title))
    if (existing) {
      nodeFor.set(card.title, existing.id)
      if (!linked(existing.id, node.id)) add([{ op: 'add_edge', id: o.newId('e'), from: existing.id, to: node.id, label: card.label }])
      continue
    }
    const id = o.newId('n')
    const piece: Op[] = [
      { op: 'add_node', id, clusterId: node.clusterId, kind: 'concept', title: card.title, ...belowNode(node, placed), ...(card.takeaway ? { data: { takeaway: card.takeaway } } : {}) },
      { op: 'add_edge', id: o.newId('e'), from: id, to: node.id, label: card.label },
    ]
    if (add(piece)) {
      nodeFor.set(card.title, id)
      placed++
    }
  }

  if (request.action === 'compare' && request.compareWith) {
    const card = cards[0]
    // The term's node: its new card, else a node already titled like the card or the term (the node itself, say).
    const self = (card && (nodeFor.get(card.title) ?? byTitle.get(titleKey(card.title))?.id)) ?? byTitle.get(titleKey(request.term))?.id
    const other = titleOnBoard(snapshot, request.compareWith)
    if (self && other && self !== other.id && !linked(self, other.id)) add([{ op: 'add_edge', id: o.newId('e'), from: self, to: other.id, label: 'contrasts with' }])
  }
  return ops
}
