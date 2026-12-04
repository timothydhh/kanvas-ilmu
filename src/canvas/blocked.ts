/**
 * A3.2 (PM3): derived "blocked" state for task nodes.
 *
 * A task or milestone is blocked when it has an incoming `blocks` edge from a
 * node that isn't done yet. This is derived from the current ViewGraph the same
 * way coverage and fog-of-war are (store/view.ts): it is never written to the
 * board and never part of an OpBatch.
 */
import type { ViewGraph, ViewNode } from '../types'

/** Node kinds that can carry task state and so can be blocked. */
const BLOCKABLE: ReadonlySet<string> = new Set(['task', 'milestone'])

export interface BlockerInfo {
  node: ViewNode
  /** True when this blocker is done and so no longer blocks. */
  satisfied: boolean
}

/** A `blocks` predecessor stops blocking once its task status is 'done'. */
export function isSatisfiedBlocker(n: ViewNode): boolean {
  return n.fields?.taskStatus === 'done'
}

/**
 * Ids of task/milestone nodes that have at least one `blocks` predecessor which
 * is not done. A blocker with no task status counts as not done.
 */
export function blockedTaskIds(graph: ViewGraph): Set<string> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const blocked = new Set<string>()
  for (const e of graph.edges) {
    if (e.label !== 'blocks') continue
    const to = byId.get(e.to)
    const from = byId.get(e.from)
    if (!to || !from) continue // dangling edge: ignore
    if (!BLOCKABLE.has(to.kind)) continue
    if (!isSatisfiedBlocker(from)) blocked.add(to.id)
  }
  return blocked
}

/**
 * Every `blocks` predecessor of `nodeId`, each with whether it is satisfied.
 * Used by the node brief's "Blocked by" summary.
 */
export function blockersOf(graph: ViewGraph, nodeId: string): BlockerInfo[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const out: BlockerInfo[] = []
  for (const e of graph.edges) {
    if (e.label !== 'blocks' || e.to !== nodeId) continue
    const from = byId.get(e.from)
    if (!from) continue
    out.push({ node: from, satisfied: isSatisfiedBlocker(from) })
  }
  return out
}
