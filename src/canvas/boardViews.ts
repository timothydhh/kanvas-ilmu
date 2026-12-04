/**
 * A3.3 (PM4, PM5): pure derivations for the board (kanban) and list views.
 *
 * These read the same ViewGraph the canvas renders and never mutate it. The
 * blocked flag is passed in (from A3.2's blockedTaskIds) so this module has one
 * source of that truth.
 */
import { STATUS_LABEL } from '../theme'
import { PRIORITY_LABEL, TASK_STATUS_LABEL } from './NodeFieldsEditor'
import type { TaskStatus } from '../shared/types'
import type { ViewGraph, ViewNode } from '../types'

/** Kanban columns, left to right. */
export const KANBAN_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'blocked', 'done']

const TASK_KINDS: ReadonlySet<string> = new Set(['task', 'milestone'])
const LOOSE = '__loose__'

export function isTaskNode(n: ViewNode): boolean {
  return TASK_KINDS.has(n.kind)
}

/** A card's status bucket: its taskStatus, or 'todo' when absent. */
export function cardStatus(n: ViewNode): TaskStatus {
  return n.fields?.taskStatus ?? 'todo'
}

export interface KanbanGroup {
  clusterId: string
  clusterName: string
  cards: ViewNode[]
}

export interface KanbanColumn {
  status: TaskStatus
  groups: KanbanGroup[]
  count: number
}

/**
 * Task/milestone nodes bucketed by status, then grouped by cluster. Loose nodes
 * (no matching cluster) go in a single trailing group. Pure.
 */
export function groupKanban(graph: ViewGraph): KanbanColumn[] {
  const clusterName = new Map(graph.clusters.map((c) => [c.id, c.name]))
  // Preserve cluster order from the graph, loose last.
  const clusterOrder = [...graph.clusters.map((c) => c.id), LOOSE]

  return KANBAN_STATUSES.map((status) => {
    const cards = graph.nodes.filter((n) => isTaskNode(n) && cardStatus(n) === status)
    const byCluster = new Map<string, ViewNode[]>()
    for (const n of cards) {
      const key = n.clusterId && clusterName.has(n.clusterId) ? n.clusterId : LOOSE
      const list = byCluster.get(key)
      if (list) list.push(n)
      else byCluster.set(key, [n])
    }
    const groups: KanbanGroup[] = clusterOrder
      .filter((id) => byCluster.has(id))
      .map((id) => ({
        clusterId: id === LOOSE ? '' : id,
        clusterName: id === LOOSE ? 'No box' : clusterName.get(id) ?? 'No box',
        cards: byCluster.get(id)!,
      }))
    return { status, groups, count: cards.length }
  })
}

export type ListSortKey = 'title' | 'kind' | 'cluster' | 'status' | 'priority' | 'dueDate'
export type SortDir = 'asc' | 'desc'

export interface ListRow {
  node: ViewNode
  clusterName: string
  statusLabel: string
  priority?: string
  dueDate?: string
  blocked: boolean
}

/** One row per node, display fields resolved. Pure. */
export function listRows(graph: ViewGraph, blockedIds: ReadonlySet<string>): ListRow[] {
  const clusterName = new Map(graph.clusters.map((c) => [c.id, c.name]))
  return graph.nodes.map((n) => {
    const statusLabel = isTaskNode(n)
      ? TASK_STATUS_LABEL[cardStatus(n)]
      : STATUS_LABEL[n.status]
    return {
      node: n,
      clusterName: n.clusterId ? clusterName.get(n.clusterId) ?? 'No box' : 'No box',
      statusLabel,
      priority: n.fields?.priority ? PRIORITY_LABEL[n.fields.priority] : undefined,
      dueDate: n.fields?.dueDate,
      blocked: blockedIds.has(n.id),
    }
  })
}

/** The comparable value for a row under a sort key. */
function sortValue(r: ListRow, key: ListSortKey): string {
  switch (key) {
    case 'title':
      return r.node.title.toLowerCase()
    case 'kind':
      return r.node.kind
    case 'cluster':
      return r.clusterName.toLowerCase()
    case 'status':
      return r.statusLabel.toLowerCase()
    case 'priority':
      return r.priority ?? ''
    case 'dueDate':
      return r.dueDate ?? ''
  }
}

/** Stable sort of rows by a column and direction. Returns a new array; does not mutate input. */
export function sortRows(rows: ListRow[], key: ListSortKey, dir: SortDir): ListRow[] {
  const sign = dir === 'asc' ? 1 : -1
  return rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => {
      const av = sortValue(a.row, key)
      const bv = sortValue(b.row, key)
      if (av < bv) return -1 * sign
      if (av > bv) return 1 * sign
      return a.i - b.i // stable: keep input order for equal values
    })
    .map((x) => x.row)
}
