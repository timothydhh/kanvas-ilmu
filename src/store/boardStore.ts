/**
 * BoardStore: the only way the canvas changes a board (A0.1).
 *
 * Every change is an OpBatch. `commit` validates the ops with the shared
 * checkBatch, applies them locally right away (optimistic), and queues them
 * for api.boards.submitOps. The local board is always
 * "last confirmed server snapshot + pending batches", so a refetch or a
 * rejected batch can be handled by replaying the pending ones (rebase).
 *
 * Plain TypeScript with subscribe/getSnapshot, so React reads it through
 * useSyncExternalStore and a Yjs-backed implementation can replace it later
 * behind the same interface.
 */
import { applyOps, checkBatch, OP_SCHEMA_VERSION } from '../shared/ops'
import type { BatchAuthor, BatchError, Op, OpBatch } from '../shared/ops'
import type { ApiError, KanvasApi, SaveStatus } from '../shared/api'
import type { BoardSnapshot, Id } from '../shared/types'

/** What the canvas needs from the API. `projects` is optional: when present it's used to find the user's role. */
export type BoardApi = Pick<KanvasApi, 'boards'> & {
  projects?: Pick<KanvasApi['projects'], 'get'>
  /** Sharing (C1 UI): members, roles, email invites and invite links. When present the canvas shows a Share button. */
  sharing?: KanvasApi['sharing']
  /** When present, the node brief's AI shortcuts call it, and the note window's Ask-AI uses `assistant`. */
  ai?: Pick<KanvasApi['ai'], 'run' | 'reportOutcome'> & Partial<Pick<KanvasApi['ai'], 'assistant'>>
  /** When present, node sources can open the file at its page, and slide cards show the real pages (`pages`, #186). */
  files?: Pick<KanvasApi['files'], 'get' | 'pages'>
  /** The live channel (K6), when the API has one. Absent on the mock API. */
  realtime?: KanvasApi['realtime']
  /** Server-backed node comments (K7, #141). When present the discussion panel persists through it; absent on the mock API. */
  comments?: KanvasApi['comments']
}
type Unsubscribe = () => void

export type CommitResult = { ok: true; batchId: Id } | { ok: false; errors: BatchError[] }

/** A batch as it was applied locally, with the board it was applied to (used by undo history). */
export interface CommittedBatch {
  batchId: Id
  ops: Op[]
  before: BoardSnapshot
  after: BoardSnapshot
}

export interface BoardStore {
  readonly boardId: Id
  getSnapshot(): BoardSnapshot
  /** The last server version this store has confirmed (what an AI job should be based on). */
  getVersion(): number
  subscribe(listener: () => void): Unsubscribe
  getSaveStatus(): SaveStatus
  subscribeSaveStatus(listener: (s: SaveStatus) => void): Unsubscribe
  /** Validate and apply `ops` as one batch, then persist it. Nothing changes if validation fails. */
  commit(ops: Op[], author?: BatchAuthor): CommitResult
  /** Called after every successful local commit. */
  onCommit(listener: (c: CommittedBatch) => void): Unsubscribe
  /**
   * Apply a batch that a teammate saved, delivered over the live channel (U25-A).
   * Remote batches advance the confirmed server snapshot and never enter undo history.
   * The store's own batches (matched by batchId) are ignored. A version gap triggers a refetch.
   */
  applyRemote(batch: OpBatch, version: number): void
  /** Called when the server drops a batch or a refetch makes a pending batch invalid. */
  onError(listener: (message: string) => void): Unsubscribe
  /** Resolves when nothing is pending or in flight (tests, before navigation). */
  flush(): Promise<void>
  dispose(): void
}

interface Pending {
  batchId: Id
  ops: Op[]
  author: BatchAuthor
  attempts: number
}

const MAX_CONFLICT_RETRIES = 3
const isApiError = (e: unknown): e is ApiError => typeof e === 'object' && e !== null && (e as ApiError).kind === 'api_error'

export interface BoardStoreOptions {
  /** Defaults to the local user. */
  author?: BatchAuthor
  newId?: () => Id
  /** ms before retrying after an offline/retryable error. */
  retryDelay?: (attempt: number) => number
}

export function createBoardStore(
  api: BoardApi,
  boardId: Id,
  initial: { snapshot: BoardSnapshot; version: number },
  opts: BoardStoreOptions = {},
): BoardStore {
  const author: BatchAuthor = opts.author ?? { type: 'user', id: 'me' }
  const newId = opts.newId ?? (() => crypto.randomUUID())
  const retryDelay = opts.retryDelay ?? ((n) => Math.min(30000, 1000 * 2 ** n))

  let server = { snapshot: initial.snapshot, version: initial.version }
  let local = initial.snapshot
  let pending: Pending[] = []
  let inFlight = false
  let offline = false
  let errored = false
  /** Set when we know the server board moved but couldn't fetch it yet; pump() refetches first. */
  let needsRefetch = false
  let offlineAttempts = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let idleWaiters: (() => void)[] = []
  // U25-A: batchIds this store authored, so our own edits echoed over the live channel are ignored.
  // Bounded FIFO — a remote echo arrives soon after the save, so a small window is enough.
  const ownBatchIds = new Set<Id>()
  const rememberOwn = (id: Id) => {
    ownBatchIds.add(id)
    if (ownBatchIds.size > 200) ownBatchIds.delete(ownBatchIds.values().next().value as Id)
  }

  const listeners = new Set<() => void>()
  const statusListeners = new Set<(s: SaveStatus) => void>()
  const commitListeners = new Set<(c: CommittedBatch) => void>()
  const errorListeners = new Set<(m: string) => void>()

  const makeBatch = (p: Pick<Pending, 'batchId' | 'ops' | 'author'>, baseVersion: number): OpBatch => ({
    batchId: p.batchId,
    schemaVersion: OP_SCHEMA_VERSION,
    boardId,
    author: p.author,
    ops: p.ops,
    state: 'applied',
    baseVersion,
    createdAt: new Date().toISOString(),
  })

  let lastStatus: SaveStatus = 'saved'
  const status = (): SaveStatus => (pending.length ? (offline ? 'offline' : 'saving') : errored ? 'error' : 'saved')
  const emit = () => {
    for (const l of listeners) l()
    const s = status()
    if (s !== lastStatus) {
      lastStatus = s
      for (const l of statusListeners) l(s)
    }
    if (!pending.length && !inFlight && !needsRefetch) {
      const w = idleWaiters
      idleWaiters = []
      w.forEach((f) => f())
    }
  }
  const reportError = (m: string) => errorListeners.forEach((l) => l(m))

  /** Rebuild the local board from the server snapshot plus pending batches, dropping any that no longer apply. */
  const rebase = () => {
    let next = server.snapshot
    const kept: Pending[] = []
    for (const p of pending) {
      const r = checkBatch(next, makeBatch(p, server.version))
      if (r.ok) {
        next = r.result
        kept.push(p)
      } else {
        reportError(`An edit was dropped because the board changed: ${r.errors[0]?.message ?? 'invalid'}`)
      }
    }
    pending = kept
    local = next
  }

  const refetch = async () => {
    const data = await api.boards.get(boardId)
    server = { snapshot: data.snapshot, version: data.version }
    rebase()
  }

  const scheduleRetry = () => {
    offline = true
    clearTimeout(retryTimer)
    retryTimer = setTimeout(() => void pump(), retryDelay(offlineAttempts++))
  }

  const pump = async (): Promise<void> => {
    if (inFlight || disposed || (!pending.length && !needsRefetch)) return emit()
    inFlight = true
    if (needsRefetch) {
      try {
        await refetch()
        needsRefetch = false
      } catch {
        inFlight = false
        scheduleRetry()
        return emit()
      }
      if (disposed) return
      if (!pending.length) {
        inFlight = false
        return emit()
      }
    }
    const p = pending[0]
    const baseVersion = server.version
    emit()
    try {
      const res = await api.boards.submitOps(makeBatch(p, baseVersion))
      if (disposed) return
      offline = false
      offlineAttempts = 0
      errored = false
      pending.shift()
      // Only a result of exactly baseVersion + 1 means nothing else landed first. A re-send
      // (duplicate) answers with the version the batch originally produced, which can be
      // higher, so it must refetch like any other jump.
      if (res.version === baseVersion + 1) {
        try {
          server = { snapshot: applyOps(server.snapshot, p.ops), version: res.version }
        } catch {
          needsRefetch = true
        }
      } else {
        needsRefetch = true
      }
    } catch (err) {
      if (disposed) return
      const code = isApiError(err) ? err.code : 'offline'
      if (code === 'conflict' && p.attempts < MAX_CONFLICT_RETRIES) {
        p.attempts++
        try {
          await refetch() // drops p if it no longer applies
        } catch {
          inFlight = false
          scheduleRetry()
          return emit()
        }
      } else if (code === 'offline' || code === 'internal' || code === 'rate_limited' || (isApiError(err) && err.retryable && code !== 'conflict')) {
        inFlight = false
        scheduleRetry()
        return emit()
      } else {
        // invalid_batch, forbidden, invalid_input, not_found, or too many conflicts: drop it.
        pending.shift()
        errored = true
        reportError(isApiError(err) ? `Couldn't save an edit: ${err.message}` : "Couldn't save an edit")
        rebase()
      }
    }
    inFlight = false
    emit()
    return pump()
  }

  return {
    boardId,
    getSnapshot: () => local,
    getVersion: () => server.version,
    subscribe(l) {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    getSaveStatus: status,
    subscribeSaveStatus(l) {
      statusListeners.add(l)
      return () => statusListeners.delete(l)
    },
    commit(ops, by = author) {
      if (disposed) return { ok: false, errors: [{ code: 'invalid_value', opIndex: null, message: 'store is closed' }] }
      const p: Pending = { batchId: newId(), ops, author: by, attempts: 0 }
      rememberOwn(p.batchId)
      const before = local
      const r = checkBatch(local, makeBatch(p, server.version))
      if (!r.ok) return { ok: false, errors: r.errors }
      local = r.result
      pending.push(p)
      for (const l of commitListeners) l({ batchId: p.batchId, ops, before, after: local })
      emit()
      void pump()
      return { ok: true, batchId: p.batchId }
    },
    applyRemote(batch, version) {
      if (disposed) return
      // Ignore our own batch echoed back, and anything we've already confirmed.
      if (ownBatchIds.has(batch.batchId) || version <= server.version) return
      if (version !== server.version + 1) {
        // A version was missed: refetch the whole board (U25-A cut line) rather than apply out of order.
        needsRefetch = true
        void pump()
        return
      }
      const r = checkBatch(server.snapshot, { ...batch, baseVersion: server.version })
      if (!r.ok) {
        // The remote batch doesn't apply cleanly to our confirmed snapshot: refetch to resync.
        needsRefetch = true
        void pump()
        return
      }
      // Advance the confirmed server snapshot. This never goes through commitListeners,
      // so a teammate's edit is not added to our undo history (settled rule, PRD §10).
      server = { snapshot: r.result, version }
      rebase() // re-validate and keep our own pending edits on top of the new snapshot
      emit()
    },
    onCommit(l) {
      commitListeners.add(l)
      return () => commitListeners.delete(l)
    },
    onError(l) {
      errorListeners.add(l)
      return () => errorListeners.delete(l)
    },
    flush: () => (pending.length || inFlight || needsRefetch ? new Promise<void>((r) => idleWaiters.push(r)) : Promise.resolve()),
    dispose() {
      disposed = true
      clearTimeout(retryTimer)
      listeners.clear()
      statusListeners.clear()
      commitListeners.clear()
      errorListeners.clear()
    },
  }
}

/** Load a board and create its store. */
export async function loadBoardStore(api: BoardApi, boardId: Id, opts?: BoardStoreOptions) {
  const data = await api.boards.get(boardId)
  return { store: createBoardStore(api, boardId, { snapshot: data.snapshot, version: data.version }, opts), progress: data.progress, projectId: data.projectId }
}
