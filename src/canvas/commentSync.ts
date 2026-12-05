/**
 * Bridge between the server comments API (K7, #141) and the brief's local
 * discussion model (U26 / A2.3). The UI renders the local `NodeComment`
 * shape; the server speaks `NodeCommentRecord`. These helpers are pure so
 * they unit-test without a DOM or a network.
 */
import type { NodeCommentRecord } from '../shared/api'
import type { NodeComment } from '../types'

/** One server record in the brief's local comment shape. */
export function recordToComment(rec: NodeCommentRecord): NodeComment {
  return {
    id: rec.id,
    author: rec.author.displayName,
    text: rec.text,
    timestamp: rec.createdAt,
    parentId: rec.parentId,
    resolved: rec.resolved,
  }
}

/**
 * A full board's records, grouped by node id, each node's comments kept in the
 * server's order (oldest first). The shape the canvas keeps in state.
 */
export function recordsByNode(records: readonly NodeCommentRecord[]): Record<string, NodeComment[]> {
  const out: Record<string, NodeComment[]> = {}
  for (const rec of records) {
    ;(out[rec.nodeId] ??= []).push(recordToComment(rec))
  }
  return out
}
