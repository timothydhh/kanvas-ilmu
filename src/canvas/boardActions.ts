/**
 * Pure builders for the canvas editing actions (context menu now, toolbar and
 * keyboard later). Each returns the ops for ONE batch, so one user action is
 * one undo step. They only read the board; the BoardStore validates and saves.
 */
import type { Op } from '../shared/ops'
import type { EdgeLabel } from '../shared/types'
import type { BoardSnapshot, Cluster, ClusterTheme, GraphEdge, GraphNode, Id, NodeKind } from '../shared/types'
import { LIMITS } from '../shared/ops'
import { NODE_H, NODE_W } from '../theme'

export const newId = (): Id => crypto.randomUUID()

const THEMES: ClusterTheme[] = ['emerald', 'indigo', 'amber', 'teal']
// Borderless canvas: placement/clamp bounds follow the C-1 contract's world, not a tight box.
const WORLD_MIN = 0
const WORLD_MAX_X = LIMITS.world.maxX - NODE_W
const WORLD_MAX_Y = LIMITS.world.maxY - NODE_H
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export interface Built {
  ops: Op[]
  /** Id of the node or box that was created, to select / edit it afterwards. */
  id: Id
}

/** The box that contains a world point (the last one drawn wins, like on screen). */
export function clusterAt(board: BoardSnapshot, x: number, y: number): Cluster | undefined {
  return [...board.clusters].reverse().find((c) => x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h)
}

function addNodeOp(n: Omit<GraphNode, 'id'> & { id: Id }): Op {
  const { id, clusterId, kind, title, x, y, fields, ...data } = n
  const op: Extract<Op, { op: 'add_node' }> = { op: 'add_node', id, clusterId, kind, title, x, y }
  if (Object.keys(data).length) op.data = data
  if (fields !== undefined) op.fields = fields
  return op
}

export interface NewNodeOptions {
  kind?: NodeKind
  title?: string
  /** `Text` makes a bare label; a sticky note has no type. */
  type?: string
}

/** A new empty node at a world point, in the box under it (if any). */
export function newNodeAt(board: BoardSnapshot, x: number, y: number, o: NewNodeOptions = {}): Built {
  const id = newId()
  const box = clusterAt(board, x, y)
  const op: Extract<Op, { op: 'add_node' }> = {
    op: 'add_node', id, clusterId: box?.id ?? null, kind: o.kind ?? 'concept', title: o.title ?? 'New node',
    x: clamp(x, WORLD_MIN, WORLD_MAX_X), y: clamp(y, WORLD_MIN, WORLD_MAX_Y),
  }
  if (o.type) op.data = { type: o.type }
  return { id, ops: [op] }
}

/** A sticky note or a bare text label (kind 'note'), which don't count towards coverage. */
export const newNoteAt = (board: BoardSnapshot, x: number, y: number, text: boolean): Built =>
  newNodeAt(board, x, y, text ? { kind: 'note', title: 'Text', type: 'Text' } : { kind: 'note', title: 'Note' })

/**
 * A manual media node (image / pdf / pptx / link) at a world point — created
 * WITHOUT any AI. It stores as the shared `file`/`link` kind; `type` names the
 * media so the placeholder and reading window know what to draw. No real file is
 * attached yet, so it shows a blank page frame until one is (U16).
 */
export function newMediaNodeAt(
  board: BoardSnapshot,
  x: number,
  y: number,
  media: { kind: NodeKind; type: string; label: string },
): Built {
  return newNodeAt(board, x, y, { kind: media.kind, type: media.type, title: media.label })
}

/** An op that grows a box just enough to hold a node placed at (x, y), or none if it already fits. */
function growBoxOps(board: BoardSnapshot, clusterId: Id | null, x: number, y: number): Op[] {
  const box = clusterId ? board.clusters.find((c) => c.id === clusterId) : undefined
  if (!box) return []
  const pad = 50
  const nx = Math.min(box.x, x - pad)
  const ny = Math.min(box.y, y - pad - 30)
  const w = Math.max(box.x + box.w, x + 210 + pad) - nx
  const h = Math.max(box.y + box.h, y + 92 + 40 + pad) - ny
  return nx !== box.x || ny !== box.y || w !== box.w || h !== box.h ? [{ op: 'update_cluster', id: box.id, patch: { x: nx, y: ny, w, h } }] : []
}

/** A new node under `nodeId` that shares its parent: same incoming edge (if any), same box. */
export function addSiblingNode(board: BoardSnapshot, nodeId: Id): Built | null {
  const n = board.nodes.find((x) => x.id === nodeId)
  if (!n) return null
  const id = newId()
  const x = n.x
  const y = clamp(n.y + 120, WORLD_MIN, WORLD_MAX_Y)
  const ops: Op[] = [{ op: 'add_node', id, clusterId: n.clusterId, kind: n.kind === 'note' ? 'note' : 'concept', title: 'New node', x, y }]
  const incoming = board.edges.find((e) => e.to === nodeId)
  if (incoming) {
    const edge: Extract<Op, { op: 'add_edge' }> = { op: 'add_edge', id: newId(), from: incoming.from, to: id, label: incoming.label }
    if (incoming.customLabel !== undefined) edge.customLabel = incoming.customLabel
    ops.push(edge)
  }
  ops.push(...growBoxOps(board, n.clusterId, x, y))
  return { id, ops }
}

/** A new empty box with its top-left corner at a world point (default 520 x 360, or the size you drew). */
export function newBoxAt(board: BoardSnapshot, x: number, y: number, w = 520, h = 360): Built {
  const id = newId()
  return {
    id,
    ops: [{ op: 'add_cluster', id, name: 'New box', theme: THEMES[board.clusters.length % THEMES.length], x: clamp(x, WORLD_MIN, WORLD_MAX_X), y: clamp(y, WORLD_MIN, WORLD_MAX_Y), w: Math.max(40, w), h: Math.max(40, h) }],
  }
}

/** A copy of a node next to the original, in the same box, without its edges. */
export function duplicateNode(board: BoardSnapshot, nodeId: Id): Built | null {
  const n = board.nodes.find((x) => x.id === nodeId)
  if (!n) return null
  const id = newId()
  return { id, ops: [addNodeOp({ ...structuredClone(n), id, title: n.title.length > 190 ? n.title : `${n.title} (copy)`, x: clamp(n.x + 40, WORLD_MIN, WORLD_MAX_X), y: clamp(n.y + 40, WORLD_MIN, WORLD_MAX_Y) })] }
}

/** A new node to the right of `parentId`, linked from it, as one batch (and the box grows to hold it). */
export function addConnectedNode(board: BoardSnapshot, parentId: Id): Built | null {
  const parent = board.nodes.find((x) => x.id === parentId)
  if (!parent) return null
  const siblings = board.edges.filter((e) => e.from === parentId).length
  const id = newId()
  const x = clamp(parent.x + 265, WORLD_MIN, WORLD_MAX_X)
  const y = clamp(parent.y - 60 + (siblings % 4) * 120, WORLD_MIN, WORLD_MAX_Y)
  const ops: Op[] = [
    { op: 'add_node', id, clusterId: parent.clusterId, kind: 'concept', title: 'New node', x, y },
    { op: 'add_edge', id: newId(), from: parentId, to: id, label: 'used in' },
  ]
  ops.push(...growBoxOps(board, parent.clusterId, x, y))
  return { id, ops }
}

export const deleteNode = (id: Id): Op[] => [{ op: 'delete_node', id }]
export const deleteNodes = (ids: readonly Id[]): Op[] => ids.map((id) => ({ op: 'delete_node', id }))
export const renameNode = (id: Id, title: string): Op[] => [{ op: 'update_node', id, patch: { title } }]
export const renameBox = (id: Id, name: string): Op[] => [{ op: 'update_cluster', id, patch: { name } }]
export const recolorBox = (id: Id, theme: ClusterTheme): Op[] => [{ op: 'update_cluster', id, patch: { theme } }]
export const deleteBox = (id: Id, keepNodes: boolean): Op[] => [{ op: 'delete_cluster', id, keepNodes }]
export const BOX_THEMES = THEMES

/** Edge labels offered when you connect two nodes (the shared vocabulary, minus `custom`). */
export const LINK_LABELS: Exclude<EdgeLabel, 'custom'>[] = ['prerequisite of', 'used in', 'example of', 'part of', 'contrasts with', 'blocks']

/** An edge between two existing nodes. */
export function connectNodes(from: Id, to: Id, label: Exclude<EdgeLabel, 'custom'>): Op[] {
  return [{ op: 'add_edge', id: newId(), from, to, label }]
}

/** A new node dropped at a world point and linked from `from`, as one batch. */
export function branchOut(board: BoardSnapshot, from: Id, x: number, y: number, label: Exclude<EdgeLabel, 'custom'>): Built {
  const b = newNodeAt(board, x, y)
  return { id: b.id, ops: [...b.ops, { op: 'add_edge', id: newId(), from, to: b.id, label }] }
}


/** A box around the given nodes, and the nodes moved into it, as one batch. */
export function groupIntoBox(board: BoardSnapshot, ids: readonly Id[]): Built | null {
  const nodes = board.nodes.filter((n) => ids.includes(n.id))
  if (nodes.length === 0) return null
  const pad = 50
  const x = Math.min(...nodes.map((n) => n.x)) - pad
  const y = Math.min(...nodes.map((n) => n.y)) - pad - 30
  const w = Math.max(...nodes.map((n) => n.x + NODE_W)) + pad - x
  const h = Math.max(...nodes.map((n) => n.y + NODE_H)) + pad - y
  const box = newBoxAt(board, x, y, w, h)
  return { id: box.id, ops: [...box.ops, ...nodes.map((n): Op => ({ op: 'update_node', id: n.id, patch: { clusterId: box.id } }))] }
}

/** Nodes whose card overlaps a world rectangle (for the marquee). */
export function nodesInRect(board: BoardSnapshot, r: { x: number; y: number; w: number; h: number }): Id[] {
  return board.nodes.filter((n) => n.x < r.x + r.w && n.x + NODE_W > r.x && n.y < r.y + r.h && n.y + NODE_H > r.y).map((n) => n.id)
}

/** A node and its edges to paste, captured from a selection so it survives across boards. */
export interface Clipboard {
  nodes: GraphNode[]
  /** Edges where both ends are in `nodes`. */
  edges: GraphEdge[]
}

/** Snapshot the selected nodes and the edges between them. */
export function copyNodes(board: BoardSnapshot, ids: readonly Id[]): Clipboard | null {
  const set = new Set(ids)
  const nodes = board.nodes.filter((n) => set.has(n.id)).map((n) => structuredClone(n))
  if (nodes.length === 0) return null
  const edges = board.edges.filter((e) => set.has(e.from) && set.has(e.to)).map((e) => structuredClone(e))
  return { nodes, edges }
}

/**
 * Paste a clipboard with its top-left corner near (x, y), as one batch: fresh ids, internal edges kept,
 * each node in the box it lands in. Returns the ops and the new node ids (to select them).
 */
export function pasteNodes(board: BoardSnapshot, clip: Clipboard, x: number, y: number): { ops: Op[]; ids: Id[] } {
  const minX = Math.min(...clip.nodes.map((n) => n.x))
  const minY = Math.min(...clip.nodes.map((n) => n.y))
  const dx = x - minX
  const dy = y - minY
  const idMap = new Map<Id, Id>(clip.nodes.map((n) => [n.id, newId()]))
  const ops: Op[] = clip.nodes.map((n) => {
    const nx = clamp(n.x + dx, WORLD_MIN, WORLD_MAX_X)
    const ny = clamp(n.y + dy, WORLD_MIN, WORLD_MAX_Y)
    const box = clusterAt(board, nx, ny)
    return addNodeOp({ ...structuredClone(n), id: idMap.get(n.id)!, clusterId: box?.id ?? null, x: nx, y: ny })
  })
  for (const e of clip.edges) {
    const edge: GraphEdge = { ...structuredClone(e), id: newId(), from: idMap.get(e.from)!, to: idMap.get(e.to)! }
    ops.push({ op: 'add_edge', ...edge })
  }
  return { ops, ids: [...idMap.values()] }
}

/** Snap threshold in world units: node edges and centres within this of another node's align. */
export const SNAP = 6

/**
 * Nudge a moving node so an edge or centre within SNAP of another node's lines up exactly.
 * Returns the adjusted (x, y) and the guide lines to draw (world coordinates).
 */
export function snapPosition(
  moving: { x: number; y: number },
  others: readonly { x: number; y: number }[],
  size = { w: NODE_W, h: NODE_H },
): { x: number; y: number; guides: { v: number[]; h: number[] } } {
  const vx = [moving.x, moving.x + size.w / 2, moving.x + size.w]
  const hy = [moving.y, moving.y + size.h / 2, moving.y + size.h]
  const pick = (lines: number[], cands: number[]) => {
    let best: { shift: number; at: number } | null = null
    for (const line of lines)
      for (const c of cands) {
        const shift = c - line
        if (Math.abs(shift) <= SNAP && (!best || Math.abs(shift) < Math.abs(best.shift))) best = { shift, at: c }
      }
    return best
  }
  const sv = pick(vx, others.flatMap((o) => [o.x, o.x + size.w / 2, o.x + size.w]))
  const sh = pick(hy, others.flatMap((o) => [o.y, o.y + size.h / 2, o.y + size.h]))
  return { x: moving.x + (sv?.shift ?? 0), y: moving.y + (sh?.shift ?? 0), guides: { v: sv ? [sv.at] : [], h: sh ? [sh.at] : [] } }
}

