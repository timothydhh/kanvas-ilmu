/**
 * Save-board-as-template (A3.6): turn an existing board snapshot into a batch of
 * C-1 ops that recreates its structure on a fresh board. Node/cluster/edge ids
 * are regenerated so the copy is independent. Pure, unit-tested.
 *
 * This is the "custom template" path: a user can reuse any board they built as
 * the starting point for a new project, through the same submitOps path as the
 * built-in templates (templates.ts).
 */
import { OP_SCHEMA_VERSION, type Op, type OpBatch } from '../shared/ops'
import type { BoardSnapshot, Id } from '../shared/types'

/**
 * Ops that recreate `snapshot` on an empty board. Ids are remapped via `newId`.
 * Node positions, sizes, kinds, fields, clusters and edges are preserved;
 * per-user data (mastery, comments) is not part of the shared snapshot and is
 * not copied.
 */
export function boardToOps(snapshot: BoardSnapshot, newId: (prefix: string) => Id): Op[] {
  const ops: Op[] = []
  const clusterId = new Map<Id, Id>()
  const nodeId = new Map<Id, Id>()

  for (const c of snapshot.clusters) {
    const id = newId('c')
    clusterId.set(c.id, id)
    ops.push({ op: 'add_cluster', id, name: c.name, theme: c.theme, x: c.x, y: c.y, w: c.w, h: c.h })
  }
  for (const n of snapshot.nodes) {
    const id = newId('n')
    nodeId.set(n.id, id)
    const { id: _id, clusterId: _c, kind, title, x, y, fields, ...data } = n
    ops.push({
      op: 'add_node', id, clusterId: n.clusterId ? clusterId.get(n.clusterId) ?? null : null,
      kind, title, x, y,
      ...(Object.keys(data).length ? { data } : {}),
      ...(fields ? { fields } : {}),
    })
  }
  for (const e of snapshot.edges) {
    const from = nodeId.get(e.from)
    const to = nodeId.get(e.to)
    if (!from || !to) continue // skip an edge whose endpoints didn't copy
    ops.push({ op: 'add_edge', id: newId('e'), from, to, label: e.label, ...(e.customLabel ? { customLabel: e.customLabel } : {}) })
  }
  return ops
}

/** A ready-to-submit batch that seeds a new (empty, version 0) board from `snapshot`. */
export function boardTemplateBatch(snapshot: BoardSnapshot, boardId: Id, userId: Id, newId: (prefix: string) => Id): OpBatch {
  return {
    batchId: newId('batch'), schemaVersion: OP_SCHEMA_VERSION, boardId, author: { type: 'user', id: userId },
    ops: boardToOps(snapshot, newId), state: 'applied', baseVersion: 0, createdAt: new Date().toISOString(),
  }
}
