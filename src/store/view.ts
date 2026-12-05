/**
 * Join shared board content with private progress, comments, and in-progress
 * drags into the View* model the canvas renders. Pure.
 */
import type { BoardSnapshot, GraphEdge, MasteryStatus } from '../shared/types'
import type { NodeComment, ViewCluster, ViewGraph, ViewNode } from '../types'

export const edgeText = (e: Pick<GraphEdge, 'label' | 'customLabel'>) => (e.label === 'custom' ? e.customLabel ?? '' : e.label)

/**
 * Fog of war, per user: a box is unlocked when no other box leads into it,
 * when the user has started any node in it, or when a node in another box
 * that points into it is mastered.
 */
export function unlockedClusters(snapshot: BoardSnapshot, progress: Readonly<Record<string, MasteryStatus>>): Set<string> {
  const clusterOf = new Map(snapshot.nodes.map((n) => [n.id, n.clusterId]))
  const fed = new Set<string>()
  const open = new Set<string>()
  for (const e of snapshot.edges) {
    const from = clusterOf.get(e.from)
    const to = clusterOf.get(e.to)
    if (!to || from === to) continue
    fed.add(to)
    if (progress[e.from] === 'mastered') open.add(to)
  }
  for (const c of snapshot.clusters) if (!fed.has(c.id)) open.add(c.id)
  for (const n of snapshot.nodes) {
    const s = progress[n.id]
    if (n.clusterId && s && s !== 'new') open.add(n.clusterId)
  }
  return open
}

export function toViewGraph(
  snapshot: BoardSnapshot,
  progress: Readonly<Record<string, MasteryStatus>>,
  team: Readonly<Record<string, MasteryStatus>>,
  comments: Readonly<Record<string, NodeComment[]>>,
  dragging: ReadonlyMap<string, { x: number; y: number }> = new Map(),
): ViewGraph {
  const open = unlockedClusters(snapshot, progress)
  const clusters: ViewCluster[] = snapshot.clusters.map((c) => ({ ...c, unlocked: open.has(c.id) }))
  const nodes: ViewNode[] = snapshot.nodes.map((n) => {
    const pos = dragging.get(n.id)
    return {
      id: n.id,
      kind: n.kind ?? 'concept',
      clusterId: n.clusterId ?? '',
      title: n.title,
      type: n.type ?? '',
      status: progress[n.id] ?? 'new',
      teamStatus: team[n.id],
      x: pos?.x ?? n.x,
      y: pos?.y ?? n.y,
      w: n.w,
      h: n.h,
      takeaway: n.takeaway ?? '',
      content: n.content ?? '',
      quiz: n.fields?.quiz?.[0],
      comments: comments[n.id] ?? [],
      fields: n.fields,
      sources: n.sources,
      origin: n.origin,
    }
  })
  const edges = snapshot.edges.map((e) => ({ id: e.id, from: e.from, to: e.to, label: edgeText(e) }))
  return { clusters, nodes, edges }
}
