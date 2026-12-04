/**
 * Canvas filters (A3.4 / PM7). A filter marks which nodes MATCH; the canvas
 * fades the non-matching ones instead of hiding them, so the spatial layout
 * stays readable.
 *
 * Pure: a filter is a predicate over a ViewNode plus board context. Unit-tested
 * without a DOM; the component only toggles which filter is active.
 */
import type { ViewGraph, ViewNode } from '../types'
import { blockedTaskIds } from './blocked'

export type CanvasFilterId = 'my-tasks' | 'due-this-week' | 'blocked' | 'not-started'

export interface CanvasFilter {
  id: CanvasFilterId
  label: string
}

/** The preset filters offered in the UI (PRD PM7), in display order. */
export const CANVAS_FILTERS: CanvasFilter[] = [
  { id: 'my-tasks', label: 'My tasks' },
  { id: 'due-this-week', label: 'Due this week' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'not-started', label: 'Not started' },
]

export interface FilterContext {
  /** The signed-in user id, for "my tasks" (assignees). */
  meUserId?: string
  /** "now", injected so tests are deterministic. */
  now?: Date
}

const isTask = (n: ViewNode): boolean => n.kind === 'task' || n.kind === 'milestone'

/** Parse a YYYY-MM-DD or ISO date to a Date, or null when absent/invalid. */
function parseDate(v: string | undefined): Date | null {
  if (!v) return null
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v)
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * Does `node` match the active filter? `blocked` is passed in (computed once per
 * board) so the predicate stays O(1) per node.
 */
export function nodeMatchesFilter(
  node: ViewNode,
  filter: CanvasFilterId,
  blocked: ReadonlySet<string>,
  ctx: FilterContext = {},
): boolean {
  switch (filter) {
    case 'my-tasks': {
      if (!isTask(node)) return false
      const assignees = node.fields?.assignees ?? []
      // With no user id, "my tasks" shows every task (demo / single-user).
      return ctx.meUserId ? assignees.includes(ctx.meUserId) : true
    }
    case 'blocked':
      return blocked.has(node.id)
    case 'not-started':
      // Tasks not started, or concepts still "new".
      return isTask(node) ? (node.fields?.taskStatus ?? 'todo') === 'todo' : node.status === 'new'
    case 'due-this-week': {
      const due = parseDate(node.fields?.dueDate)
      if (!due) return false
      const now = ctx.now ?? new Date()
      const in7 = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)
      return due >= startOfDay(now) && due <= in7
    }
    default:
      return true
  }
}

function startOfDay(d: Date): Date {
  const c = new Date(d)
  c.setHours(0, 0, 0, 0)
  return c
}

/**
 * The set of node ids that match the active filter. `null` filter = no filter
 * (every node matches, nothing faded). Computes `blocked` once.
 */
export function matchingNodeIds(graph: ViewGraph, filter: CanvasFilterId | null, ctx: FilterContext = {}): Set<string> {
  if (!filter) return new Set(graph.nodes.map((n) => n.id))
  const blocked = blockedTaskIds(graph)
  const out = new Set<string>()
  for (const n of graph.nodes) if (nodeMatchesFilter(n, filter, blocked, ctx)) out.add(n.id)
  return out
}
