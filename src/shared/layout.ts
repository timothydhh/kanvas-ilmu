/**
 * Layout (C1.4). Computes positions for boxes and nodes: the AI never picks coordinates.
 * Map generation, Markdown import and auto-layout all call `layoutBoard`.
 *
 * Nodes are layered top to bottom inside each box, then the boxes and loose nodes are packed
 * in input order. Edges between boxes don't move anything, because boxes are packed, not layered.
 * `part of` and `example of` point from the detail to the whole, so they are laid out the other way round:
 * the whole sits above its parts. A node with its own `w`/`h` (a card someone resized) keeps that size;
 * the rest get the default card size. The same input always gives the same positions.
 */
import ELK, { type ElkExtendedEdge, type ElkNode } from 'elkjs/lib/elk.bundled.js'
import type { Op } from './ops'
import type { BoardSnapshot, EdgeLabel, Id } from './types'

export interface LayoutInput {
  clusters: readonly { id: Id }[]
  nodes: readonly { id: Id; clusterId: Id | null; w?: number; h?: number }[]
  /** A board's own edges can go in as they are: the label says which way the edge points. */
  edges: readonly { from: Id; to: Id; label?: EdgeLabel }[]
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface BoardLayout {
  clusters: Map<Id, Rect>
  nodes: Map<Id, { x: number; y: number }>
}

export interface LayoutOptions {
  /** Top-left corner of the packed result. Default (0, 0). */
  origin?: { x: number; y: number }
  nodeWidth?: number
  nodeHeight?: number
}

// Card size and box padding match NODE_W/NODE_H in src/theme.ts and fitClusterToNode in src/App.tsx.
export const NODE_WIDTH = 210
export const NODE_HEIGHT = 92
const PAD = { top: 80, left: 50, bottom: 90, right: 50 }

const ROOT_OPTIONS = {
  'elk.algorithm': 'rectpacking',
  'elk.aspectRatio': '1.6',
  'elk.spacing.nodeNode': '120',
  'elk.padding': '[top=0,left=0,bottom=0,right=0]',
}

const BOX_OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.randomSeed': '1',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.spacing.nodeNode': '40',
  'elk.layered.spacing.nodeNodeBetweenLayers': '60',
  'elk.padding': `[top=${PAD.top},left=${PAD.left},bottom=${PAD.bottom},right=${PAD.right}]`,
}

/** Labels that point from the detail up to the whole. */
export const UPWARD_LABELS: ReadonlySet<EdgeLabel> = new Set<EdgeLabel>(['part of', 'example of'])

// The bundled build runs in the browser and in Node without a worker.
const elk = new ELK()

export async function layoutBoard(input: LayoutInput, options: LayoutOptions = {}): Promise<BoardLayout> {
  const width = options.nodeWidth ?? NODE_WIDTH
  const height = options.nodeHeight ?? NODE_HEIGHT

  const members = new Map<Id, ElkNode[]>(input.clusters.map((c) => [c.id, []]))
  const boxOf = new Map<Id, Id | null>()
  const loose: ElkNode[] = []
  for (const n of input.nodes) {
    const leaf: ElkNode = { id: n.id, width: n.w ?? width, height: n.h ?? height }
    const box = n.clusterId === null ? undefined : members.get(n.clusterId)
    // A node whose box isn't in the input is placed as a loose node.
    if (box && n.clusterId !== null) {
      box.push(leaf)
      boxOf.set(n.id, n.clusterId)
    } else {
      loose.push(leaf)
      boxOf.set(n.id, null)
    }
  }

  const boxEdges = new Map<Id, ElkExtendedEdge[]>()
  input.edges.forEach((e, i) => {
    const box = boxOf.get(e.from)
    if (box == null || box !== boxOf.get(e.to) || e.from === e.to) return
    const list = boxEdges.get(box) ?? []
    const up = e.label !== undefined && UPWARD_LABELS.has(e.label)
    list.push({ id: `e${i}`, sources: [up ? e.to : e.from], targets: [up ? e.from : e.to] })
    boxEdges.set(box, list)
  })

  const graph: ElkNode = {
    id: 'layout-root',
    layoutOptions: ROOT_OPTIONS,
    children: [
      ...input.clusters.map((c): ElkNode => {
        const children = members.get(c.id) ?? []
        // An empty box keeps room for one card, so a new node has somewhere to go.
        return children.length === 0
          ? { id: c.id, width: width + PAD.left + PAD.right, height: height + PAD.top + PAD.bottom }
          : { id: c.id, layoutOptions: BOX_OPTIONS, children, edges: boxEdges.get(c.id) ?? [] }
      }),
      ...loose,
    ],
  }

  const out = await elk.layout(graph)
  const ox = options.origin?.x ?? 0
  const oy = options.origin?.y ?? 0
  const layout: BoardLayout = { clusters: new Map(), nodes: new Map() }
  for (const child of out.children ?? []) {
    const x = ox + (child.x ?? 0)
    const y = oy + (child.y ?? 0)
    if (members.has(child.id)) {
      layout.clusters.set(child.id, { x: Math.round(x), y: Math.round(y), w: Math.round(child.width ?? 0), h: Math.round(child.height ?? 0) })
      for (const n of child.children ?? []) {
        layout.nodes.set(n.id, { x: Math.round(x + (n.x ?? 0)), y: Math.round(y + (n.y ?? 0)) })
      }
    } else {
      layout.nodes.set(child.id, { x: Math.round(x), y: Math.round(y) })
    }
  }
  return layout
}

/**
 * Ops that move `board` to `layout`: `update_cluster` for boxes and one `move_nodes` for nodes.
 * Anything already in place is left out, so an empty array means nothing moves.
 */
export function layoutOps(board: BoardSnapshot, layout: BoardLayout): Op[] {
  const ops: Op[] = []
  for (const c of board.clusters) {
    const r = layout.clusters.get(c.id)
    if (r && (r.x !== c.x || r.y !== c.y || r.w !== c.w || r.h !== c.h)) {
      ops.push({ op: 'update_cluster', id: c.id, patch: { x: r.x, y: r.y, w: r.w, h: r.h } })
    }
  }
  const moves = board.nodes.flatMap((n) => {
    const p = layout.nodes.get(n.id)
    return p && (p.x !== n.x || p.y !== n.y) ? [{ id: n.id, x: p.x, y: p.y }] : []
  })
  if (moves.length > 0) ops.push({ op: 'move_nodes', moves })
  return ops
}
