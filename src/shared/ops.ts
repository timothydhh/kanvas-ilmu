/**
 * C-1 Graph operations (shared contract, PRD §7.1).
 *
 * Author: Track A (Canvas & UX). Reviewer: Track B (Backend & AI).
 * Every change to a board is an OpBatch: toolbar edits, AI proposals,
 * imports, undo/redo, and sync. The server imports the same functions, so
 * client and server always agree on what a valid batch is.
 *
 * applyOps and invertOps are pure. checkBatch / validateBatch never throw,
 * so they are safe on untrusted input (AI output, network payloads).
 */
import { ACYCLIC_EDGE_LABELS } from './types'
import type {
  BoardSnapshot,
  Cluster,
  ClusterTheme,
  EdgeLabel,
  GraphEdge,
  GraphNode,
  Id,
  NodeFields,
  NodeKind,
  NodeOrigin,
  SourceKind,
  TaskPriority,
  TaskStatus,
} from './types'

/** Bump on any breaking change to `Op` or `OpBatch`. */
export const OP_SCHEMA_VERSION = 1

/** Optional node keys. In a patch, `null` removes them (JSON-safe, unlike `undefined`). */
type OptionalNodeKey = 'type' | 'takeaway' | 'content' | 'w' | 'h' | 'sources' | 'origin' | 'fields'

/**
 * What `update_node` may change. `id` is fixed and position goes through
 * `move_nodes`. `clusterId: null` makes the node loose; for the optional keys
 * `null` removes the field. `fields` merges one level deep (see patchNode).
 */
/** A `fields` patch: each key sets a value, or removes it with `null`. */
export type FieldsPatch = { [K in keyof NodeFields]?: NodeFields[K] | null }

export type NodePatch = Partial<Pick<GraphNode, 'clusterId' | 'kind' | 'title'>> & {
  [K in Exclude<OptionalNodeKey, 'fields'>]?: GraphNode[K] | null
} & { fields?: FieldsPatch | null }
export type ClusterPatch = Partial<Omit<Cluster, 'id'>>

export type Op =
  | { op: 'add_cluster'; id: Id; name: string; theme: ClusterTheme; x: number; y: number; w: number; h: number }
  | { op: 'update_cluster'; id: Id; patch: ClusterPatch }
  /** Deletes the box. Its nodes are deleted too unless `keepNodes` (then they become loose: clusterId null). */
  | { op: 'delete_cluster'; id: Id; keepNodes: boolean }
  | {
      op: 'add_node'
      id: Id
      clusterId: Id | null
      kind: NodeKind
      title: string
      x: number
      y: number
      /** Remaining optional node data (takeaway, content, sources…). */
      data?: Partial<Omit<GraphNode, 'id' | 'clusterId' | 'kind' | 'title' | 'x' | 'y' | 'fields'>>
      fields?: NodeFields
    }
  | { op: 'update_node'; id: Id; patch: NodePatch }
  | { op: 'move_nodes'; moves: { id: Id; x: number; y: number }[] }
  /** Deletes the node and every edge touching it. */
  | { op: 'delete_node'; id: Id }
  | { op: 'add_edge'; id: Id; from: Id; to: Id; label: EdgeLabel; customLabel?: string }
  | { op: 'delete_edge'; id: Id }

export type OpName = Op['op']

export type BatchAuthor =
  | { type: 'user'; id: Id }
  /** id = AI job id. */
  | { type: 'ai'; id: Id }
  /** id = import job id. */
  | { type: 'import'; id: Id }

export type BatchState = 'proposed' | 'applied' | 'rejected'

export interface OpBatch {
  /** Client-generated UUID. The server treats re-sends of the same id as no-ops (idempotent). */
  batchId: Id
  schemaVersion: number
  boardId: Id
  author: BatchAuthor
  ops: Op[]
  /** AI batches start as 'proposed' and only apply when accepted. */
  state: BatchState
  /** Board version the client had when it made this batch. */
  baseVersion: number
  createdAt: string
}

/** Validation failures, shared by client and server. */
export type BatchErrorCode =
  | 'unknown_schema_version'
  | 'duplicate_id'
  | 'missing_node'
  | 'missing_cluster'
  | 'missing_edge'
  | 'cycle'
  | 'limit_exceeded'
  | 'invalid_value'

export interface BatchError {
  code: BatchErrorCode
  /** Index into `ops`, or null when the problem is about the batch as a whole. */
  opIndex: number | null
  message: string
}

/** Limits enforced by validation. First guesses; tune with real data. */
export const LIMITS = {
  /** High enough that the undo of any action (e.g. deleting a full box) is a valid batch. */
  maxOpsPerBatch: 20000,
  maxNodesPerBoard: 5000,
  maxIdLength: 100,
  maxTitleLength: 200,
  maxLabelLength: 60,
  maxTakeawayLength: 1000,
  maxContentLength: 20000,
  maxListLength: 100,
  maxUrlLength: 2000,
  world: { minX: -10000, minY: -10000, maxX: 20000, maxY: 20000 },
  minClusterSize: 40,
  /** Explicit node size bounds (K1). Each of w/h is clamped to this range. */
  minNodeSize: 40,
  maxNodeSize: 4000,
} as const

export class OpError extends Error {
  constructor(
    public readonly code: BatchErrorCode,
    message: string,
    public readonly opIndex: number,
  ) {
    super(`op ${opIndex}: ${message}`)
    this.name = 'OpError'
  }
}

// Runtime value lists, checked against the types so they can't drift.
const keysOf = <T extends string>(r: Record<T, true>) => Object.keys(r) as T[]
const NODE_KINDS = keysOf<NodeKind>({ concept: true, task: true, milestone: true, note: true, file: true, link: true })
const THEMES = keysOf<ClusterTheme>({ emerald: true, amber: true, indigo: true, teal: true })
const EDGE_LABELS = keysOf<EdgeLabel>({
  'prerequisite of': true, 'used in': true, 'example of': true, 'part of': true, 'contrasts with': true, blocks: true, custom: true,
})
const TASK_STATUSES = keysOf<TaskStatus>({ todo: true, in_progress: true, blocked: true, done: true })
const PRIORITIES = keysOf<TaskPriority>({ low: true, medium: true, high: true })
const SOURCE_KINDS = keysOf<SourceKind>({ file: true, note: true, ai: true, external: true })
const ORIGIN_BY = keysOf<NodeOrigin['by']>({ friend: true, ai: true })
const isAcyclicLabel = (l: string) => (ACYCLIC_EDGE_LABELS as readonly string[]).includes(l)

// ---------------------------------------------------------------------------
// Working board: mutable, indexed copy used inside one call. Lookups are O(1)
// and deleting a node only touches its own edges.
// ---------------------------------------------------------------------------

class WorkingBoard {
  clusters: Map<Id, Cluster>
  nodes: Map<Id, GraphNode>
  edges = new Map<Id, GraphEdge>()
  private incident = new Map<Id, Set<Id>>()

  constructor(b: BoardSnapshot) {
    this.clusters = new Map(b.clusters.map((c) => [c.id, c]))
    this.nodes = new Map(b.nodes.map((n) => [n.id, n]))
    for (const e of b.edges) this.putEdge(e)
  }

  private putEdge(e: GraphEdge) {
    this.edges.set(e.id, e)
    for (const end of [e.from, e.to]) {
      let s = this.incident.get(end)
      if (!s) this.incident.set(end, (s = new Set()))
      s.add(e.id)
    }
  }

  private dropEdge(id: Id) {
    const e = this.edges.get(id)
    if (!e) return
    this.edges.delete(id)
    this.incident.get(e.from)?.delete(id)
    this.incident.get(e.to)?.delete(id)
  }

  edgesOf(nodeId: Id): GraphEdge[] {
    return [...(this.incident.get(nodeId) ?? [])].map((id) => this.edges.get(id)!)
  }

  membersOf(clusterId: Id): GraphNode[] {
    return [...this.nodes.values()].filter((n) => n.clusterId === clusterId)
  }

  private removeNode(id: Id) {
    for (const e of this.edgesOf(id)) this.dropEdge(e.id)
    this.incident.delete(id)
    this.nodes.delete(id)
  }

  apply(o: Op, i: number) {
    switch (o.op) {
      case 'add_cluster': {
        if (this.clusters.has(o.id)) throw new OpError('duplicate_id', `cluster ${o.id} already exists`, i)
        const { id, name, theme, x, y, w, h } = o
        this.clusters.set(id, { id, name, theme, x, y, w, h })
        return
      }
      case 'update_cluster': {
        const c = this.clusters.get(o.id)
        if (!c) throw new OpError('missing_cluster', `cluster ${o.id} not found`, i)
        this.clusters.set(o.id, patchObject(c, o.patch))
        return
      }
      case 'delete_cluster':
        if (!this.clusters.has(o.id)) throw new OpError('missing_cluster', `cluster ${o.id} not found`, i)
        this.clusters.delete(o.id)
        for (const n of this.membersOf(o.id)) {
          if (o.keepNodes) this.nodes.set(n.id, { ...n, clusterId: null })
          else this.removeNode(n.id)
        }
        return
      case 'add_node':
        if (this.nodes.has(o.id)) throw new OpError('duplicate_id', `node ${o.id} already exists`, i)
        this.nodes.set(o.id, nodeFromAddOp(o))
        return
      case 'update_node': {
        const n = this.nodes.get(o.id)
        if (!n) throw new OpError('missing_node', `node ${o.id} not found`, i)
        this.nodes.set(o.id, patchNode(n, o.patch))
        return
      }
      case 'move_nodes':
        for (const m of o.moves) if (!this.nodes.has(m.id)) throw new OpError('missing_node', `node ${m.id} not found`, i)
        for (const m of o.moves) this.nodes.set(m.id, { ...this.nodes.get(m.id)!, x: m.x, y: m.y })
        return
      case 'delete_node':
        if (!this.nodes.has(o.id)) throw new OpError('missing_node', `node ${o.id} not found`, i)
        this.removeNode(o.id)
        return
      case 'add_edge': {
        if (this.edges.has(o.id)) throw new OpError('duplicate_id', `edge ${o.id} already exists`, i)
        if (!this.nodes.has(o.from)) throw new OpError('missing_node', `edge source ${o.from} not found`, i)
        if (!this.nodes.has(o.to)) throw new OpError('missing_node', `edge target ${o.to} not found`, i)
        const e: GraphEdge = { id: o.id, from: o.from, to: o.to, label: o.label }
        if (o.customLabel !== undefined) e.customLabel = o.customLabel
        this.putEdge(e)
        return
      }
      case 'delete_edge':
        if (!this.edges.has(o.id)) throw new OpError('missing_edge', `edge ${o.id} not found`, i)
        this.dropEdge(o.id)
        return
      default:
        throw new OpError('invalid_value', `unknown op ${String((o as { op?: unknown }).op)}`, i)
    }
  }

  toSnapshot(): BoardSnapshot {
    return { clusters: [...this.clusters.values()], nodes: [...this.nodes.values()], edges: [...this.edges.values()] }
  }
}

function nodeFromAddOp(o: Extract<Op, { op: 'add_node' }>): GraphNode {
  const n: GraphNode = { ...(o.data ?? {}), id: o.id, clusterId: o.clusterId, kind: o.kind, title: o.title, x: o.x, y: o.y }
  if (o.fields !== undefined) n.fields = o.fields
  return n
}

/** The add_node op that recreates `n` exactly. */
function addOpFromNode(n: GraphNode): Op {
  const { id, clusterId, kind, title, x, y, fields, ...data } = n
  const op: Extract<Op, { op: 'add_node' }> = { op: 'add_node', id, clusterId, kind, title, x, y }
  if (Object.keys(data).length) op.data = data
  if (fields !== undefined) op.fields = fields
  return op
}

function addOpFromEdge(e: GraphEdge): Op {
  const op: Extract<Op, { op: 'add_edge' }> = { op: 'add_edge', id: e.id, from: e.from, to: e.to, label: e.label }
  if (e.customLabel !== undefined) op.customLabel = e.customLabel
  return op
}

/** Keys where `null` is a real value rather than "remove this key". */
const NULL_IS_VALUE = new Set(['clusterId'])

/** Shallow-merge a patch. `null`/`undefined` remove optional keys; `id` never changes. */
function patchObject<T extends { id: Id }>(obj: T, patch: object): T {
  const out: Record<string, unknown> = { ...obj }
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'id' || k === '__proto__') continue
    if (v === undefined || (v === null && !NULL_IS_VALUE.has(k))) delete out[k]
    else out[k] = v
  }
  return out as T
}

/**
 * Node patches merge `fields` one level deep: `{ fields: { dueDate } }` sets
 * only dueDate, a `null` inside removes that key, and `fields: null` removes
 * all of them. An empty result removes `fields`.
 */
function patchNode(n: GraphNode, patch: NodePatch): GraphNode {
  const f = patch.fields
  if (f === undefined || f === null) return patchObject(n, patch)
  const merged: Record<string, unknown> = { ...(n.fields ?? {}) }
  for (const [k, v] of Object.entries(f)) {
    // Allow-list: a key like "__proto__" must never reach the assignment below
    // (JSON.parse keeps it as an own key, and assigning it sets the prototype).
    if (!FIELD_KEYS.has(k)) continue
    if (v === null || v === undefined) delete merged[k]
    else merged[k] = v
  }
  return patchObject(n, { ...patch, fields: Object.keys(merged).length ? merged : null })
}

/** Inverse patch for an update_node: like snapshotKeys, but `fields` only restores the sub-keys the patch touched. */
function inverseNodePatch(n: GraphNode, patch: NodePatch): NodePatch {
  const inv = snapshotKeys(n, Object.keys(patch)) as NodePatch
  const f = patch.fields
  if (f !== undefined && f !== null) {
    if (n.fields === undefined) inv.fields = null
    else {
      const old = n.fields as Record<string, unknown>
      inv.fields = Object.fromEntries(Object.keys(f).map((k) => [k, old[k] === undefined ? null : old[k]])) as FieldsPatch
    }
  }
  return inv
}

/** Current values of `keys`, with `null` for absent keys so applying it removes them. */
function snapshotKeys(obj: object, keys: string[]): Record<string, unknown> {
  const src = obj as Record<string, unknown>
  return Object.fromEntries(keys.filter((k) => k !== 'id').map((k) => [k, src[k] === undefined ? null : src[k]]))
}

// ---------------------------------------------------------------------------
// applyOps / invertOps
// ---------------------------------------------------------------------------

/**
 * Apply ops in order and return the new board. Throws OpError on a missing
 * reference, duplicate id, or unknown op. Run validateBatch first if the input
 * isn't trusted.
 */
export function applyOps(board: BoardSnapshot, ops: readonly Op[]): BoardSnapshot {
  const b = new WorkingBoard(board)
  ops.forEach((o, i) => b.apply(o, i))
  return b.toSnapshot()
}

/**
 * Return ops that undo `ops`. `before` is the board `ops` were applied to.
 * applyOps(applyOps(before, ops), invertOps(before, ops)) has the same
 * contents as `before` (array order of restored items may differ).
 */
export function invertOps(before: BoardSnapshot, ops: readonly Op[]): Op[] {
  const b = new WorkingBoard(before)
  const steps: Op[][] = [] // undo for each op, in the order it must run

  ops.forEach((o, i) => {
    switch (o.op) {
      case 'add_cluster': {
        // Nodes that already pointed at this id (invalid board) get it back.
        const stale = b.membersOf(o.id)
        steps.push([
          { op: 'delete_cluster', id: o.id, keepNodes: true },
          ...stale.map((n): Op => ({ op: 'update_node', id: n.id, patch: { clusterId: o.id } })),
        ])
        break
      }
      case 'update_cluster': {
        const c = b.clusters.get(o.id)
        if (!c) throw new OpError('missing_cluster', `cluster ${o.id} not found`, i)
        steps.push([{ op: 'update_cluster', id: o.id, patch: snapshotKeys(c, Object.keys(o.patch)) as ClusterPatch }])
        break
      }
      case 'delete_cluster': {
        const c = b.clusters.get(o.id)
        if (!c) throw new OpError('missing_cluster', `cluster ${o.id} not found`, i)
        const members = b.membersOf(o.id)
        const restore: Op = { op: 'add_cluster', ...c }
        if (o.keepNodes) {
          steps.push([restore, ...members.map((n): Op => ({ op: 'update_node', id: n.id, patch: { clusterId: o.id } }))])
        } else {
          const edges = new Map<Id, GraphEdge>()
          for (const n of members) for (const e of b.edgesOf(n.id)) edges.set(e.id, e)
          steps.push([restore, ...members.map(addOpFromNode), ...[...edges.values()].map(addOpFromEdge)])
        }
        break
      }
      case 'add_node':
        steps.push([{ op: 'delete_node', id: o.id }])
        break
      case 'update_node': {
        const n = b.nodes.get(o.id)
        if (!n) throw new OpError('missing_node', `node ${o.id} not found`, i)
        steps.push([{ op: 'update_node', id: o.id, patch: inverseNodePatch(n, o.patch) }])
        break
      }
      case 'move_nodes': {
        const moves = o.moves.map((m) => {
          const n = b.nodes.get(m.id)
          if (!n) throw new OpError('missing_node', `node ${m.id} not found`, i)
          return { id: n.id, x: n.x, y: n.y }
        })
        steps.push([{ op: 'move_nodes', moves }])
        break
      }
      case 'delete_node': {
        const n = b.nodes.get(o.id)
        if (!n) throw new OpError('missing_node', `node ${o.id} not found`, i)
        steps.push([addOpFromNode(n), ...b.edgesOf(o.id).map(addOpFromEdge)])
        break
      }
      case 'add_edge':
        steps.push([{ op: 'delete_edge', id: o.id }])
        break
      case 'delete_edge': {
        const e = b.edges.get(o.id)
        if (!e) throw new OpError('missing_edge', `edge ${o.id} not found`, i)
        steps.push([addOpFromEdge(e)])
        break
      }
      default:
        throw new OpError('invalid_value', `unknown op ${String((o as { op?: unknown }).op)}`, i)
    }
    b.apply(o, i)
  })

  return steps.reverse().flat() // undo the last op first
}

// ---------------------------------------------------------------------------
// Cycles among ordering edges ('prerequisite of', 'blocks')
// ---------------------------------------------------------------------------

function orderingAdjacency(edges: Iterable<GraphEdge>) {
  const adj = new Map<Id, Id[]>()
  for (const e of edges) {
    if (!isAcyclicLabel(e.label)) continue
    let list = adj.get(e.from)
    if (!list) adj.set(e.from, (list = []))
    list.push(e.to)
  }
  return adj
}

/** One cycle among ordering edges (first id repeated at the end), or null. Iterative. */
export function findOrderingCycle(edges: readonly GraphEdge[]): Id[] | null {
  const adj = orderingAdjacency(edges)
  const state = new Map<Id, 1 | 2>() // 1 = on path, 2 = finished
  for (const start of adj.keys()) {
    if (state.has(start)) continue
    const path: Id[] = [start]
    const cursor: number[] = [0]
    state.set(start, 1)
    while (path.length) {
      const id = path[path.length - 1]
      const next = adj.get(id) ?? []
      const k = cursor[cursor.length - 1]
      if (k >= next.length) {
        state.set(id, 2)
        path.pop()
        cursor.pop()
        continue
      }
      cursor[cursor.length - 1] = k + 1
      const to = next[k]
      const s = state.get(to)
      if (s === 1) return [...path.slice(path.indexOf(to)), to]
      if (s === undefined) {
        state.set(to, 1)
        path.push(to)
        cursor.push(0)
      }
    }
  }
  return null
}

/** A cycle that runs through one of `through`, or null. Breadth-first from each edge's target back to its source. */
export function findCycleThrough(edges: readonly GraphEdge[], through: readonly GraphEdge[]): Id[] | null {
  const adj = orderingAdjacency(edges)
  for (const e of through) {
    const parent = new Map<Id, Id | null>([[e.to, null]])
    const queue = [e.to]
    for (let q = 0; q < queue.length; q++) {
      const id = queue[q]
      if (id === e.from) {
        const path: Id[] = []
        for (let cur: Id | null = id; cur !== null; cur = parent.get(cur) ?? null) path.push(cur)
        return [...path.reverse(), e.to]
      }
      for (const next of adj.get(id) ?? []) {
        if (!parent.has(next)) {
          parent.set(next, id)
          queue.push(next)
        }
      }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

type Rec = Record<string, unknown>
type Problem = { code: BatchErrorCode; message: string } | null

const bad = (message: string): Problem => ({ code: 'invalid_value', message })
const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const isText = (v: unknown, max: number): v is string => isStr(v, max) && v.trim().length > 0
const isId = (v: unknown): v is Id => isText(v, LIMITS.maxIdLength)
const oneOf = (v: unknown, list: readonly string[]) => typeof v === 'string' && list.includes(v)
const isList = (v: unknown, every: (x: unknown) => boolean) => Array.isArray(v) && v.length <= LIMITS.maxListLength && v.every(every)
/** Real calendar date with zero-padded parts. */
function validYmd(y: number, m: number, d: number) {
  if (m < 1 || m > 12 || d < 1) return false
  const days = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return d <= days[m - 1]
}
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](\d{2}):(\d{2}))$/
/** Strict ISO-8601 timestamp with `Z` or an offset, e.g. 2026-12-02T10:00:00Z. Doesn't rely on Date.parse (differs between engines). */
const isIsoDateTime = (v: unknown) => {
  if (typeof v !== 'string') return false
  const m = DATETIME_RE.exec(v)
  if (!m) return false
  const [y, mo, d, h, mi, sec, oh, om] = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)))
  return validYmd(y, mo, d) && h <= 23 && mi <= 59 && sec <= 59 && oh <= 23 && om <= 59
}
/** `YYYY-MM-DD` or a full ISO timestamp (task start/due dates). */
const isIsoDate = (v: unknown) => {
  if (typeof v !== 'string') return false
  const m = DATE_RE.exec(v)
  return m ? validYmd(Number(m[1]), Number(m[2]), Number(m[3])) : isIsoDateTime(v)
}
const { world } = LIMITS
const inWorld = (x: number, y: number) => x >= world.minX && x <= world.maxX && y >= world.minY && y <= world.maxY
const unknownKey = (o: Rec, allowed: Set<string>) => Object.keys(o).find((k) => !allowed.has(k))

const NODE_KEYS = new Set(['id', 'clusterId', 'kind', 'title', 'type', 'takeaway', 'content', 'x', 'y', 'w', 'h', 'sources', 'origin', 'fields'])
const NODE_PATCH_KEYS = ['clusterId', 'kind', 'title', 'type', 'takeaway', 'content', 'w', 'h', 'sources', 'origin', 'fields']
const NODE_OPTIONAL = ['type', 'takeaway', 'content', 'w', 'h', 'sources', 'origin', 'fields']
const ADD_NODE_DATA_KEYS = new Set(['type', 'takeaway', 'content', 'w', 'h', 'sources', 'origin'])
const SOURCE_KEYS = new Set(['fileId', 'page', 'quote', 'kind'])
const ORIGIN_KEYS = new Set(['by', 'messageId', 'grounded'])
const FIELD_KEYS = new Set(['quiz', 'assignees', 'taskStatus', 'startDate', 'dueDate', 'priority', 'checklist', 'fileId', 'url'])
const CLUSTER_KEYS = new Set(['id', 'name', 'theme', 'x', 'y', 'w', 'h'])
const CLUSTER_PATCH_KEYS = ['name', 'theme', 'x', 'y', 'w', 'h']

const isQuiz = (q: unknown) =>
  isObj(q) &&
  isText(q.q, 1000) &&
  Array.isArray(q.options) &&
  q.options.length >= 1 &&
  q.options.length <= 10 &&
  q.options.every((o) => isText(o, 1000)) &&
  Number.isInteger(q.answer) &&
  (q.answer as number) >= 0 &&
  (q.answer as number) < q.options.length

const isSource = (s: unknown) =>
  isObj(s) &&
  !unknownKey(s, SOURCE_KEYS) &&
  isId(s.fileId) &&
  (s.page === undefined || (Number.isInteger(s.page) && (s.page as number) >= 1)) &&
  (s.quote === undefined || isStr(s.quote, 2000)) &&
  (s.kind === undefined || oneOf(s.kind, SOURCE_KINDS))

const isOrigin = (o: unknown) => isObj(o) && !unknownKey(o, ORIGIN_KEYS) && oneOf(o.by, ORIGIN_BY) && typeof o.grounded === 'boolean' && (o.messageId === undefined || isId(o.messageId))

function fieldsProblem(f: unknown): Problem {
  if (!isObj(f)) return bad('fields must be an object')
  const extra = unknownKey(f, FIELD_KEYS)
  if (extra) return bad(`unknown field fields.${extra}`)
  if (f.quiz !== undefined && !isList(f.quiz, isQuiz)) return bad('fields.quiz must be a list of quiz items with a valid answer index')
  if (f.assignees !== undefined && !isList(f.assignees, isId)) return bad('fields.assignees must be a list of user ids')
  if (f.taskStatus !== undefined && !oneOf(f.taskStatus, TASK_STATUSES)) return bad(`fields.taskStatus must be one of ${TASK_STATUSES.join(', ')}`)
  if (f.priority !== undefined && !oneOf(f.priority, PRIORITIES)) return bad(`fields.priority must be one of ${PRIORITIES.join(', ')}`)
  if (f.startDate !== undefined && !isIsoDate(f.startDate)) return bad('fields.startDate must be YYYY-MM-DD or an ISO timestamp')
  if (f.dueDate !== undefined && !isIsoDate(f.dueDate)) return bad('fields.dueDate must be YYYY-MM-DD or an ISO timestamp')
  if (f.checklist !== undefined && !isList(f.checklist, (c) => isObj(c) && isId(c.id) && isStr(c.text, 1000) && typeof c.done === 'boolean')) {
    return bad('fields.checklist items need id, text, and done')
  }
  if (f.fileId !== undefined && !isId(f.fileId)) return bad('fields.fileId must be an id')
  if (f.url !== undefined && !isText(f.url, LIMITS.maxUrlLength)) return bad('fields.url must be a string')
  return null
}

/** Full check of a node as it exists after the batch. */
function nodeProblem(n: Rec): Problem {
  const extra = unknownKey(n, NODE_KEYS)
  if (extra) return bad(`unknown field ${extra}`)
  if (!isId(n.id)) return bad('id must be a non-empty string')
  if (n.clusterId !== null && !isId(n.clusterId)) return bad('clusterId must be an id or null')
  if (!oneOf(n.kind, NODE_KINDS)) return bad(`kind must be one of ${NODE_KINDS.join(', ')}`)
  if (!isText(n.title, LIMITS.maxTitleLength)) return bad(`title must be 1–${LIMITS.maxTitleLength} characters`)
  if (n.type !== undefined && !isStr(n.type, LIMITS.maxTitleLength)) return bad('type must be a string')
  if (n.takeaway !== undefined && !isStr(n.takeaway, LIMITS.maxTakeawayLength)) return bad(`takeaway must be up to ${LIMITS.maxTakeawayLength} characters`)
  if (n.content !== undefined && !isStr(n.content, LIMITS.maxContentLength)) return bad(`content must be up to ${LIMITS.maxContentLength} characters`)
  if (!isNum(n.x) || !isNum(n.y)) return bad('position must be finite numbers')
  if (!inWorld(n.x, n.y)) return bad('node is outside the world bounds')
  for (const k of ['w', 'h'] as const) {
    if (n[k] !== undefined && !(isNum(n[k]) && (n[k] as number) >= LIMITS.minNodeSize && (n[k] as number) <= LIMITS.maxNodeSize)) {
      return bad(`${k} must be a number between ${LIMITS.minNodeSize} and ${LIMITS.maxNodeSize}`)
    }
  }
  if (n.sources !== undefined && !isList(n.sources, isSource)) return bad(`sources must be a list of { fileId, page?, quote?, kind? }, with kind one of ${SOURCE_KINDS.join(', ')}`)
  if (n.origin !== undefined && !isOrigin(n.origin)) return bad(`origin must be { by, messageId?, grounded }, with by one of ${ORIGIN_BY.join(', ')}`)
  if (n.fields !== undefined) return fieldsProblem(n.fields)
  return null
}

function clusterProblem(c: Rec): Problem {
  const extra = unknownKey(c, CLUSTER_KEYS)
  if (extra) return bad(`unknown field ${extra}`)
  if (!isText(c.name, LIMITS.maxTitleLength)) return bad(`name must be 1–${LIMITS.maxTitleLength} characters`)
  if (!oneOf(c.theme, THEMES)) return bad(`theme must be one of ${THEMES.join(', ')}`)
  if (![c.x, c.y, c.w, c.h].every(isNum)) return bad('position and size must be finite numbers')
  const [x, y, w, h] = [c.x, c.y, c.w, c.h] as number[]
  if (w < LIMITS.minClusterSize || h < LIMITS.minClusterSize) return bad(`must be at least ${LIMITS.minClusterSize}px`)
  if (!inWorld(x, y) || !inWorld(x + w, y + h)) return bad('outside the world bounds')
  return null
}

function patchProblem(patch: unknown, allowed: string[], optional: string[]): Problem {
  if (!isObj(patch)) return bad('patch must be an object')
  const keys = Object.keys(patch)
  if (keys.length === 0) return bad('patch is empty')
  for (const k of keys) {
    if (!allowed.includes(k)) return bad(k === 'x' || k === 'y' ? 'use move_nodes to change a node position' : `cannot change ${k}`)
    const v = patch[k]
    if ((v === undefined || v === null) && !optional.includes(k) && !NULL_IS_VALUE.has(k)) return bad(`${k} cannot be removed`)
  }
  return null
}

/** Structural check of one op before anything is applied. */
function opShapeProblem(o: unknown): Problem {
  if (!isObj(o)) return bad('op must be an object')
  switch (o.op) {
    case 'add_cluster': {
      const { op: _op, ...cluster } = o
      return isId(o.id) ? clusterProblem(cluster) : bad('add_cluster needs an id')
    }
    case 'update_cluster':
      return isId(o.id) ? patchProblem(o.patch, CLUSTER_PATCH_KEYS, []) : bad('update_cluster needs an id')
    case 'delete_cluster':
      if (!isId(o.id)) return bad('delete_cluster needs an id')
      return typeof o.keepNodes === 'boolean' ? null : bad('delete_cluster needs keepNodes: true or false')
    case 'add_node': {
      if (!isId(o.id)) return bad('add_node needs an id')
      const extra = unknownKey(o, new Set(['op', 'id', 'clusterId', 'kind', 'title', 'x', 'y', 'data', 'fields']))
      if (extra) return bad(`unknown field ${extra}`)
      if (o.data !== undefined) {
        if (!isObj(o.data)) return bad('data must be an object')
        const dataExtra = unknownKey(o.data, ADD_NODE_DATA_KEYS)
        if (dataExtra) return bad(`data.${dataExtra} is not allowed`)
      }
      return null // field rules run on the resulting node
    }
    case 'update_node': {
      if (!isId(o.id)) return bad('update_node needs an id')
      const p = patchProblem(o.patch, NODE_PATCH_KEYS, NODE_OPTIONAL)
      if (p) return p
      // Unknown keys inside a fields patch are rejected before anything is applied, like add_node does.
      const f = (o.patch as Rec).fields
      if (f !== undefined && f !== null) {
        if (!isObj(f)) return bad('fields must be an object, or null to remove it')
        const extra = unknownKey(f, FIELD_KEYS)
        if (extra) return bad(`unknown field fields.${extra}`)
      }
      return null
    }
    case 'move_nodes': {
      if (!Array.isArray(o.moves) || o.moves.length === 0) return bad('move_nodes needs at least one move')
      if (o.moves.length > LIMITS.maxNodesPerBoard) return { code: 'limit_exceeded', message: 'too many moves' }
      const seen = new Set<unknown>()
      for (const m of o.moves) {
        if (!isObj(m) || !isId(m.id)) return bad('each move needs a node id')
        if (seen.has(m.id)) return bad(`move_nodes lists ${m.id} twice`)
        seen.add(m.id)
      }
      return null
    }
    case 'delete_node':
    case 'delete_edge':
      return isId(o.id) ? null : bad(`${o.op} needs an id`)
    case 'add_edge': {
      const extra = unknownKey(o, new Set(['op', 'id', 'from', 'to', 'label', 'customLabel']))
      if (extra) return bad(`unknown field ${extra}`)
      if (!isId(o.id) || !isId(o.from) || !isId(o.to)) return bad('add_edge needs string id, from, and to')
      if (o.from === o.to) return bad('edge cannot connect a node to itself')
      if (!oneOf(o.label, EDGE_LABELS)) return bad(`label must be one of ${EDGE_LABELS.join(', ')}`)
      if (o.label === 'custom' && !isText(o.customLabel, LIMITS.maxLabelLength)) return bad(`custom edges need a customLabel of 1–${LIMITS.maxLabelLength} characters`)
      if (o.label !== 'custom' && o.customLabel !== undefined) return bad('customLabel is only for custom edges')
      return null
    }
    default:
      return bad(`unknown op ${JSON.stringify(o.op)}`)
  }
}

function batchHeaderProblems(batch: Rec): BatchError[] {
  const errs: BatchError[] = []
  const push = (code: BatchErrorCode, message: string) => errs.push({ code, opIndex: null, message })
  if (batch.schemaVersion !== OP_SCHEMA_VERSION) {
    push('unknown_schema_version', `schemaVersion ${String(batch.schemaVersion)} is not supported, expected ${OP_SCHEMA_VERSION}`)
  }
  if (!isId(batch.batchId)) push('invalid_value', 'batch needs a batchId')
  if (!isId(batch.boardId)) push('invalid_value', 'batch needs a boardId')
  if (!isObj(batch.author) || !oneOf(batch.author.type, ['user', 'ai', 'import']) || !isId(batch.author.id)) {
    push('invalid_value', 'author needs a type (user, ai, import) and an id')
  }
  if (!oneOf(batch.state, ['proposed', 'applied', 'rejected'])) push('invalid_value', 'state must be proposed, applied, or rejected')
  if (!Number.isInteger(batch.baseVersion) || (batch.baseVersion as number) < 0) push('invalid_value', 'baseVersion must be a non-negative integer')
  if (!isIsoDateTime(batch.createdAt)) push('invalid_value', 'createdAt must be an ISO timestamp with Z or an offset')
  return errs
}

export type CheckResult = { ok: true; errors: []; result: BoardSnapshot } | { ok: false; errors: BatchError[] }

function check(board: BoardSnapshot, batch: unknown): CheckResult {
  const fail = (errors: BatchError[]): CheckResult => ({ ok: false, errors })
  if (!isObj(batch)) return fail([{ code: 'invalid_value', opIndex: null, message: 'batch must be an object' }])

  const errors = batchHeaderProblems(batch)
  if (!Array.isArray(batch.ops)) return fail([...errors, { code: 'invalid_value', opIndex: null, message: 'batch needs an ops list' }])
  const ops = batch.ops as unknown[]
  if (ops.length === 0) errors.push({ code: 'invalid_value', opIndex: null, message: 'batch has no ops' })
  if (ops.length > LIMITS.maxOpsPerBatch) errors.push({ code: 'limit_exceeded', opIndex: null, message: `batch has more than ${LIMITS.maxOpsPerBatch} ops` })
  ops.forEach((o, i) => {
    const p = opShapeProblem(o)
    if (p) errors.push({ ...p, opIndex: i })
  })
  if (errors.length) return fail(errors)

  // Apply, remembering the last op that touched each node/cluster.
  const b = new WorkingBoard(board)
  const touchedNodes = new Map<Id, number>()
  const touchedClusters = new Map<Id, number>()
  const newOrderingEdges: GraphEdge[] = []
  try {
    ;(ops as Op[]).forEach((o, i) => {
      b.apply(o, i)
      if (o.op === 'add_node' || o.op === 'update_node') touchedNodes.set(o.id, i)
      if (o.op === 'move_nodes') for (const m of o.moves) touchedNodes.set(m.id, i)
      if (o.op === 'add_cluster' || o.op === 'update_cluster') touchedClusters.set(o.id, i)
      if (o.op === 'add_edge' && isAcyclicLabel(o.label)) newOrderingEdges.push(b.edges.get(o.id)!)
    })
  } catch (err) {
    if (err instanceof OpError) return fail([{ code: err.code, opIndex: err.opIndex, message: err.message }])
    throw err
  }

  // Only what this batch touched is checked, so a board that is already
  // slightly invalid (e.g. imported data) can still be edited.
  for (const [id, i] of touchedClusters) {
    const c = b.clusters.get(id)
    const p = c && clusterProblem(c as unknown as Rec)
    if (p) errors.push({ ...p, opIndex: i, message: `cluster ${id}: ${p.message}` })
  }
  for (const [id, i] of touchedNodes) {
    const n = b.nodes.get(id)
    if (!n) continue // deleted later in the batch
    const p = nodeProblem(n as unknown as Rec)
    if (p) errors.push({ ...p, opIndex: i, message: `node ${id}: ${p.message}` })
    else if (n.clusterId !== null && !b.clusters.has(n.clusterId)) {
      errors.push({ code: 'missing_cluster', opIndex: i, message: `node ${id} is in missing cluster ${n.clusterId}` })
    }
  }
  if (b.nodes.size > LIMITS.maxNodesPerBoard && b.nodes.size > board.nodes.length) {
    errors.push({ code: 'limit_exceeded', opIndex: null, message: `board would have more than ${LIMITS.maxNodesPerBoard} nodes` })
  }

  const result = b.toSnapshot()
  // A new cycle can only appear through an edge this batch added.
  const live = newOrderingEdges.filter((e) => b.edges.has(e.id))
  const cycle = live.length ? findCycleThrough(result.edges, live) : null
  if (cycle) {
    const opIndex = (ops as Op[]).findIndex((o) => o.op === 'add_edge' && live.some((e) => e.id === o.id && cycle.includes(e.from) && cycle.includes(e.to)))
    errors.push({ code: 'cycle', opIndex: opIndex >= 0 ? opIndex : null, message: `ordering edges form a cycle: ${cycle.join(' → ')}` })
  }
  return errors.length ? fail(errors) : { ok: true, errors: [], result }
}

/**
 * Validate a batch and, if valid, return the resulting board so callers don't
 * apply twice. Never throws.
 */
export function checkBatch(board: BoardSnapshot, batch: unknown): CheckResult {
  try {
    return check(board, batch)
  } catch (err) {
    const message = `could not validate batch: ${err instanceof Error ? err.message : String(err)}`
    return { ok: false, errors: [{ code: 'invalid_value', opIndex: null, message }] }
  }
}

/** Validation errors for a batch; empty means valid. Never throws. */
export function validateBatch(board: BoardSnapshot, batch: OpBatch | unknown): BatchError[] {
  return checkBatch(board, batch).errors
}

/** Signatures implemented above, kept for consumers that type against them. */
export type ApplyOps = typeof applyOps
export type InvertOps = typeof invertOps
export type ValidateBatch = typeof validateBatch
