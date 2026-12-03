/**
 * AI proposals on the canvas (A1.8). The AI only ever proposes: its ops sit in
 * a staging layer drawn as ghost cards, and nothing touches the board until the
 * user accepts, all at once or one box at a time. Pure functions, no React.
 */
import { checkBatch, OP_SCHEMA_VERSION, type Op, type OpBatch } from '../shared/ops'
import type { BoardSnapshot, Cluster, GraphEdge, GraphNode, Id } from '../shared/types'

export interface Staged {
  /** Ops to apply when accepted (new maps are moved beside the existing board). */
  ops: Op[]
  /** What the board would gain. */
  ghosts: BoardSnapshot
  /** Why it can't be applied, if it can't. */
  error?: string
  proposedNodes: number
}

const NODE_W = 210
const NODE_H = 92
const GAP = 160

const refsExisting = (ops: readonly Op[], existing: ReadonlySet<Id>) =>
  ops.some((o) => (o.op === 'add_edge' && (existing.has(o.from) || existing.has(o.to))) || (o.op === 'add_node' && o.clusterId !== null && existing.has(o.clusterId)) || o.op === 'update_node' || o.op === 'update_cluster' || o.op === 'move_nodes' || o.op === 'delete_node' || o.op === 'delete_edge' || o.op === 'delete_cluster')

/**
 * A proposal that only adds new things (a generated map) is moved to the right of the existing board so it doesn't
 * land on top of it. One that attaches to existing nodes (expand a node) keeps its coordinates, which the server
 * already placed next to them. Call this once, when the proposal arrives.
 */
export function translateProposal(board: BoardSnapshot, ops: readonly Op[]): Op[] {
  const existing = new Set<Id>([...board.nodes.map((n) => n.id), ...board.clusters.map((c) => c.id)])
  if (refsExisting(ops, existing)) return [...ops]
  const xs = ops.flatMap((o) => (o.op === 'add_cluster' || o.op === 'add_node' ? [o.x] : []))
  const ys = ops.flatMap((o) => (o.op === 'add_cluster' || o.op === 'add_node' ? [o.y] : []))
  if (!xs.length) return [...ops]
  const bx = [...board.clusters.map((c) => c.x + c.w), ...board.nodes.map((n) => n.x + NODE_W)]
  const by = [...board.clusters.map((c) => c.y), ...board.nodes.map((n) => n.y)]
  const dx = (bx.length ? Math.max(...bx) + GAP : 200) - Math.min(...xs)
  const dy = (by.length ? Math.min(...by) : 200) - Math.min(...ys)
  return ops.map((o) => (o.op === 'add_cluster' || o.op === 'add_node' ? { ...o, x: o.x + dx, y: o.y + dy } : o))
}

/** What accepting `ops` would add to the board, or why it can't be applied. Cheap enough to run on every change. */
export function previewProposal(board: BoardSnapshot, ops: readonly Op[]): Staged {
  const proposedNodes = ops.filter((o) => o.op === 'add_node').length
  const batch: OpBatch = { batchId: 'preview', schemaVersion: OP_SCHEMA_VERSION, boardId: 'preview', author: { type: 'ai', id: 'preview' }, ops: [...ops], state: 'applied', baseVersion: 0, createdAt: new Date().toISOString() }
  const r = checkBatch(board, batch)
  if (!r.ok) return { ops: [...ops], ghosts: { clusters: [], nodes: [], edges: [] }, error: r.errors[0]?.message ?? 'The proposal is not valid for this board.', proposedNodes }
  const oldNodes = new Set(board.nodes.map((n) => n.id))
  const oldClusters = new Set(board.clusters.map((c) => c.id))
  const oldEdges = new Set(board.edges.map((e) => e.id))
  return {
    ops: [...ops],
    proposedNodes,
    ghosts: {
      clusters: r.result.clusters.filter((c) => !oldClusters.has(c.id)),
      nodes: r.result.nodes.filter((n) => !oldNodes.has(n.id)),
      edges: r.result.edges.filter((e) => !oldEdges.has(e.id)),
    },
  }
}

/** Translate, then preview: the first look at a proposal. */
export const stageProposal = (board: BoardSnapshot, ops: readonly Op[]): Staged => previewProposal(board, translateProposal(board, ops))

/** The ops that belong to the chosen new boxes: the boxes, their nodes, and edges that join them to each other or to the board. */
export function opsForBoxes(ops: readonly Op[], boxIds: ReadonlySet<Id>, board: BoardSnapshot): Op[] {
  const nodeIds = new Set(ops.flatMap((o) => (o.op === 'add_node' && o.clusterId !== null && boxIds.has(o.clusterId) ? [o.id] : [])))
  const existing = new Set(board.nodes.map((n) => n.id))
  const ok = (id: Id) => nodeIds.has(id) || existing.has(id)
  return ops.filter((o) => {
    if (o.op === 'add_cluster') return boxIds.has(o.id)
    if (o.op === 'add_node') return nodeIds.has(o.id)
    if (o.op === 'add_edge') return ok(o.from) && ok(o.to) && (nodeIds.has(o.from) || nodeIds.has(o.to))
    return false
  })
}

/** Whether the proposal can be accepted a box at a time: it only adds new boxes (with their nodes). */
export const canSplitByBox = (ghosts: BoardSnapshot) => ghosts.clusters.length > 1

export function ghostBounds(g: BoardSnapshot): { x: number; y: number; w: number; h: number } | null {
  const xs: number[] = []
  const ys: number[] = []
  for (const c of g.clusters) { xs.push(c.x, c.x + c.w); ys.push(c.y, c.y + c.h) }
  for (const n of g.nodes) { xs.push(n.x, n.x + NODE_W); ys.push(n.y, n.y + NODE_H) }
  if (!xs.length) return null
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

export type GhostCluster = Cluster
export type GhostNode = GraphNode
export type GhostEdge = GraphEdge
