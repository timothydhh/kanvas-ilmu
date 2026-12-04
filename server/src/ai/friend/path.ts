import type { BoardSnapshot, GraphNode, Id, MasteryStatus } from '../../../../src/shared/types'

/**
 * "What should I do next?" (Study Friend FR7, Flow C): the map's path order read against the caller's
 * private mastery. Pure functions; the engine flies to the pick and the model phrases the reason.
 */

/**
 * The study nodes (concepts) in path order. A 'prerequisite of' or 'blocks' link puts its start first, and a
 * 'part of' link puts the whole before its parts. Ties keep box order (boxes as the board lists them, loose
 * nodes last), then the order of the nodes. Nodes on a loop of mixed links keep that order at the end.
 */
export function studyOrder(snapshot: BoardSnapshot): GraphNode[] {
  const nodes = snapshot.nodes.filter((n) => n.kind === 'concept')
  const boxRank = new Map(snapshot.clusters.map((c, i) => [c.id, i]))
  const rank = new Map(nodes.map((n, i) => [n.id, [n.clusterId === null ? snapshot.clusters.length : (boxRank.get(n.clusterId) ?? snapshot.clusters.length), i] as const]))
  const before = (a: Id, b: Id) => {
    const [ra, rb] = [rank.get(a)!, rank.get(b)!]
    return ra[0] - rb[0] || ra[1] - rb[1]
  }

  const next = new Map<Id, Id[]>()
  const waiting = new Map<Id, number>(nodes.map((n) => [n.id, 0]))
  for (const e of snapshot.edges) {
    const [first, then] = e.label === 'part of' ? [e.to, e.from] : e.label === 'prerequisite of' || e.label === 'blocks' ? [e.from, e.to] : [null, null]
    if (!first || !then || first === then || !rank.has(first) || !rank.has(then)) continue
    next.set(first, [...(next.get(first) ?? []), then])
    waiting.set(then, waiting.get(then)! + 1)
  }

  // Kahn's sort, always taking the earliest ready node, so the order reads box by box where links allow.
  const ready = nodes.filter((n) => waiting.get(n.id) === 0).map((n) => n.id)
  const order: Id[] = []
  while (ready.length) {
    ready.sort(before)
    const id = ready.shift()!
    order.push(id)
    for (const to of next.get(id) ?? []) {
      const left = waiting.get(to)! - 1
      waiting.set(to, left)
      if (left === 0) ready.push(to)
    }
  }
  const placed = new Set(order)
  const byId = new Map(nodes.map((n) => [n.id, n]))
  return [...order, ...nodes.map((n) => n.id).filter((id) => !placed.has(id))].map((id) => byId.get(id)!)
}

/**
 * Why a node is next:
 *   continue  the earliest node the user is learning
 *   review    the earliest node marked for review, when nothing is being learned
 *   start     the first node on the path, with nothing before it done
 *   next      the first node not started, now that everything before it on the path is understood
 */
export type NextReason = 'continue' | 'review' | 'start' | 'next'

export type NextPick =
  | { status: 'pick'; node: GraphNode; reason: NextReason; mastery: MasteryStatus; after: GraphNode | null; understood: number; total: number }
  /** Every study node is understood. */
  | { status: 'done'; total: number }
  /** No study nodes on the board. */
  | { status: 'empty' }

/**
 * The node to study next. `progress` is the caller's private mastery; without it every node counts as not
 * started, so the pick is simply the first node on the path.
 */
export function pickNext(snapshot: BoardSnapshot, progress?: Readonly<Record<Id, MasteryStatus>>): NextPick {
  const order = studyOrder(snapshot)
  if (!order.length) return { status: 'empty' }
  const status = (n: GraphNode): MasteryStatus => progress?.[n.id] ?? 'new'
  const understood = order.filter((n) => status(n) === 'mastered').length
  const pick = (node: GraphNode, reason: NextReason): NextPick => ({ status: 'pick', node, reason, mastery: status(node), after: reason === 'next' ? doneBefore(snapshot, node, order) : null, understood, total: order.length })

  const learning = order.find((n) => status(n) === 'learning')
  if (learning) return pick(learning, 'continue')
  const review = order.find((n) => status(n) === 'review')
  if (review) return pick(review, 'review')
  const i = order.findIndex((n) => status(n) === 'new')
  if (i < 0) return { status: 'done', total: order.length }
  return pick(order[i], i === 0 ? 'start' : 'next')
}

/** The understood node that leads into `node`, latest on the path first: a direct prerequisite, or its whole. */
function doneBefore(snapshot: BoardSnapshot, node: GraphNode, order: readonly GraphNode[]): GraphNode | null {
  const leadsIn = new Set(
    snapshot.edges.flatMap((e) => (e.label === 'part of' && e.from === node.id ? [e.to] : (e.label === 'prerequisite of' || e.label === 'blocks') && e.to === node.id ? [e.from] : [])),
  )
  for (let i = order.indexOf(node) - 1; i >= 0; i--) if (leadsIn.has(order[i].id)) return order[i]
  return null
}

/** LX16 labels: the model words its reason from these, never from the stored values. */
export const MASTERY_LABEL: Record<MasteryStatus, string> = { new: 'not started', learning: 'learning', mastered: 'understood', review: 'needs review' }
