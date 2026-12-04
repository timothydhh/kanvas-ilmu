import { LIMITS, type Op } from '../../../../src/shared/ops'
import type { BoardSnapshot, Cluster, GraphNode, Id } from '../../../../src/shared/types'
import { titleKey } from '../context'
import type { AiMessage } from '../ports'
import { findAndPoint } from './actions'
import { searchBoard, type BoardMatch } from './search'
import { lastPointedNode } from './state'

/**
 * What a Flow C request is about (Study Friend FR8, FR9): "explain this", "quiz me on this box".
 * The words the user named win, then the selection, then the node Friend last pointed at.
 */

export type Target = { kind: 'node'; node: GraphNode } | { kind: 'box'; box: Cluster } | { kind: 'nodes'; nodes: GraphNode[] }

export interface TargetInput {
  snapshot: BoardSnapshot
  /** What the model read as the thing named, if anything. Words like "this" find nothing and fall through. */
  query?: string
  selection?: { nodeIds: Id[]; clusterIds: Id[] }
  history: readonly AiMessage[]
}

/** The thing the request names, or null. `boxes: false` for requests about one node only (expand, open brief). */
export function resolveTarget(input: TargetInput, options: { boxes: boolean }): Target | null {
  const { snapshot, query, selection, history } = input
  const nodes = new Map(snapshot.nodes.map((n) => [n.id, n]))
  const boxes = new Map(snapshot.clusters.map((c) => [c.id, c]))

  if (query) {
    const found = findAndPoint(snapshot, query, options.boxes ? {} : { kinds: ['node'] })
    if (found.status === 'found' && byName(found.match)) {
      const hit = found.match.kind === 'node' ? nodes.get(found.match.id) : undefined
      if (hit) return { kind: 'node', node: hit }
      const box = boxes.get(found.match.id)
      if (box) return { kind: 'box', box }
    }
    const named = found.status === 'several' ? found.matches.filter(byName) : found.status === 'path' && byName(found.from) && byName(found.to) ? found.action.nodeIds.map((id) => ({ id })) : []
    const hits = named.flatMap((m) => nodes.get(m.id) ?? [])
    if (hits.length) return options.boxes && hits.length > 1 ? { kind: 'nodes', nodes: hits } : { kind: 'node', node: hits[0] }
  }

  const picked = (selection?.nodeIds ?? []).flatMap((id) => nodes.get(id) ?? [])
  if (picked.length) return options.boxes && picked.length > 1 ? { kind: 'nodes', nodes: picked } : { kind: 'node', node: picked[0] }
  const box = options.boxes ? (selection?.clusterIds ?? []).flatMap((id) => boxes.get(id) ?? [])[0] : undefined
  if (box) return { kind: 'box', box }

  const pointed = lastPointedNode(history, snapshot)
  return pointed ? { kind: 'node', node: nodes.get(pointed)! } : null
}

/**
 * A request names a node by its title or a box by its name. A match in a node's body alone ("simpler" in a
 * paragraph about simple models) is a word the user used to ask, not the thing they meant.
 */
const byName = (m: BoardMatch) => m.matchedIn.includes('title') || m.matchedIn.includes('name')

/** The node among `candidates` whose title best fits `words`, or null when none is a confident match. */
export function bestNodeAmong(candidates: readonly GraphNode[], words: string): GraphNode | null {
  if (!candidates.length) return null
  const [top] = searchBoard({ clusters: [], nodes: [...candidates], edges: [] }, words, { limit: 1, kinds: ['node'] })
  return top && top.score >= 0.25 && top.coverage >= 0.5 && byName(top) ? (candidates.find((n) => n.id === top.id) ?? null) : null
}

// ---------------------------------------------------------------- "difference between X and Y"

/** Most characters of the comparison note's body. Long enough for a few lines, short enough to read on a card. */
export const MAX_NOTE_CHARS = 600
// The note goes under the pair, about one card below the lower of the two.
const NOTE_GAP = 200

/**
 * A proposal for a mix-up between two nodes (Flow C): a 'contrasts with' link between them unless one is there
 * already, and a note card holding the model's comparison unless a note of that name exists. Empty when there
 * is nothing to add. Positions come from here, never from the model.
 */
export function compareOps(snapshot: BoardSnapshot, a: GraphNode, b: GraphNode, note: string | undefined, newId: (prefix: string) => Id): Op[] {
  const ops: Op[] = []
  const linked = snapshot.edges.some((e) => e.label === 'contrasts with' && ((e.from === a.id && e.to === b.id) || (e.from === b.id && e.to === a.id)))
  const title = clipTitle(`${a.title} vs ${b.title}`)
  // Either way round, so asking again about "B and A" doesn't add a second note.
  const taken = new Set([title, clipTitle(`${b.title} vs ${a.title}`)].map(titleKey))
  const body = note?.trim()
  if (body && !snapshot.nodes.some((n) => taken.has(titleKey(n.title)))) {
    const { world } = LIMITS
    ops.push({
      op: 'add_node',
      id: newId('n'),
      // In their box when they share one; a note between two boxes stays loose.
      clusterId: a.clusterId !== null && a.clusterId === b.clusterId ? a.clusterId : null,
      kind: 'note',
      title,
      x: Math.min(Math.max(Math.round((a.x + b.x) / 2), world.minX), world.maxX),
      y: Math.min(Math.max(Math.max(a.y, b.y) + NOTE_GAP, world.minY), world.maxY),
      data: { content: body.length > MAX_NOTE_CHARS ? `${body.slice(0, MAX_NOTE_CHARS - 1)}…` : body },
    })
  }
  if (!linked) ops.push({ op: 'add_edge', id: newId('e'), from: a.id, to: b.id, label: 'contrasts with' })
  return ops
}

const clipTitle = (s: string) => (s.length > LIMITS.maxTitleLength ? `${s.slice(0, LIMITS.maxTitleLength - 1)}…` : s)
