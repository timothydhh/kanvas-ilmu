/**
 * In-memory boards API with the same rules as the server (shared checkBatch,
 * versions, idempotent batch ids, conflict vs invalid_batch). Used when the
 * canvas runs without the app shell, and in tests.
 */
import { checkBatch } from '../shared/ops'
import type { ApiError, Board, BoardWithContent } from '../shared/api'
import type { BoardSnapshot, Id, MasteryStatus } from '../shared/types'
import type { BoardApi } from './boardStore'

const STATE_DEPENDENT = new Set(['missing_node', 'missing_cluster', 'missing_edge', 'duplicate_id', 'cycle'])
const apiError = (code: ApiError['code'], message: string, extra: Partial<ApiError> = {}): ApiError => ({
  kind: 'api_error',
  code,
  message,
  retryable: code === 'conflict' || code === 'offline',
  ...extra,
})

export function createLocalBoardApi(boards: Record<Id, { snapshot: BoardSnapshot; progress?: Record<Id, MasteryStatus> }>): BoardApi {
  const db = new Map(
    Object.entries(boards).map(([id, b]) => [
      id,
      { id, projectId: 'local', name: id, version: 0, updatedAt: new Date().toISOString(), snapshot: b.snapshot, progress: { ...(b.progress ?? {}) }, seen: new Map<Id, string>() },
    ]),
  )
  const find = (id: Id) => {
    const b = db.get(id)
    if (!b) throw apiError('not_found', `board ${id} not found`)
    return b
  }
  const meta = (b: ReturnType<typeof find>): Board => ({ id: b.id, projectId: b.projectId, name: b.name, version: b.version, updatedAt: b.updatedAt })

  return {
    boards: {
      async list() {
        return [...db.values()].map(meta)
      },
      async get(id): Promise<BoardWithContent> {
        const b = find(id)
        return { ...meta(b), snapshot: b.snapshot, progress: { ...b.progress } }
      },
      async create(projectId, name) {
        const id = crypto.randomUUID()
        db.set(id, { id, projectId, name, version: 0, updatedAt: new Date().toISOString(), snapshot: { clusters: [], nodes: [], edges: [] }, progress: {}, seen: new Map() })
        return meta(find(id))
      },
      async rename(id, name) {
        const b = find(id)
        b.name = name
        return meta(b)
      },
      async submitOps(batch) {
        const b = find(batch.boardId)
        const fingerprint = JSON.stringify(batch.ops)
        const seen = b.seen.get(batch.batchId)
        if (seen !== undefined) {
          if (seen !== fingerprint) throw apiError('invalid_input', 'batchId reused for different ops')
          return { version: b.version, duplicate: true }
        }
        const r = checkBatch(b.snapshot, batch)
        if (!r.ok) {
          const stateOnly = r.errors.every((e) => STATE_DEPENDENT.has(e.code))
          throw stateOnly
            ? apiError('conflict', 'the board changed', { batchErrors: r.errors })
            : apiError('invalid_batch', r.errors[0]?.message ?? 'invalid batch', { batchErrors: r.errors })
        }
        b.snapshot = r.result
        b.version += 1
        b.updatedAt = new Date().toISOString()
        b.seen.set(batch.batchId, fingerprint)
        return { version: b.version, duplicate: false }
      },
      async setProgress(boardId, nodeId, status) {
        find(boardId).progress[nodeId] = status
      },
    },
  }
}
