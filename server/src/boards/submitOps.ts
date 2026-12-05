import { createHash } from 'node:crypto'
import { checkBatch } from '../../../src/shared/ops'
import type { BatchError, BatchErrorCode, OpBatch } from '../../../src/shared/ops'
import type { SubmitOpsResult } from '../../../src/shared/api'
import { HttpError } from '../errors'
import { DuplicateBatchError, VersionConflictError } from './repo'
import type { BoardRepo } from './repo'

export type { SubmitOpsResult }

export interface SubmitOpsContext {
  repo: BoardRepo
  /** Authenticated user making the request. */
  userId: string
  /** How many times to retry when another write lands between our read and our append. */
  maxAttempts?: number
  /** Called once with the stored batch after it is newly applied (not for re-sends), e.g. to broadcast it. Must not throw. */
  onApplied?: (batch: OpBatch, version: number) => void
}

/**
 * Validation errors that can be caused by someone else's edit since `baseVersion`
 * (the batch was fine when it was made). Anything else is wrong with the batch itself.
 */
const STATE_DEPENDENT = new Set<BatchErrorCode>(['missing_node', 'missing_cluster', 'missing_edge', 'duplicate_id', 'cycle'])

/**
 * Persist one op batch to a board (Track B B0.4, B0.5).
 *
 * - Idempotent: re-sending a batch that was already applied returns its version with `duplicate: true`.
 *   Reusing a batch id for different ops is rejected (`invalid_input`), never silently dropped.
 * - Validated with the shared `checkBatch`, so client and server agree on what is valid.
 * - Ops address nodes by id, so a batch made at an older `baseVersion` is accepted if it is still
 *   valid against the current board. If it fails only because the board moved (missing ids,
 *   duplicate ids, a new cycle), the error is `conflict` (retryable: refetch and rebase). Any
 *   other problem is `invalid_batch`, even for a stale batch, so clients never retry it forever.
 * - A `user` author is always replaced by the authenticated user.
 *
 * Authorization (can this user edit this board?) is checked by the caller before this runs.
 */
export async function submitOps(ctx: SubmitOpsContext, boardId: string, input: unknown): Promise<SubmitOpsResult> {
  const { repo, userId, maxAttempts = 3 } = ctx
  const batch = normalize(input, boardId, userId)
  const fingerprint = fingerprintOf(batch)

  for (let attempt = 1; ; attempt++) {
    // Checked on every attempt: after losing a race, the winner may have been this same batch.
    const already = await repo.findBatch(boardId, batch.batchId)
    if (already) return resend(already.version, already.fingerprint, fingerprint, batch.batchId)

    const board = await repo.getBoard(boardId)
    if (!board) throw new HttpError('not_found', `board ${boardId} not found`)
    if (batch.baseVersion > board.version) {
      throw new HttpError('invalid_input', `baseVersion ${batch.baseVersion} is ahead of the board (version ${board.version})`)
    }

    const checked = checkBatch(board.snapshot, batch)
    if (!checked.ok) {
      if (batch.baseVersion < board.version && checked.errors.every(isStateDependent)) {
        throw new HttpError('conflict', `batch no longer applies to board version ${board.version}`, checked.errors)
      }
      throw new HttpError('invalid_batch', 'batch failed validation', checked.errors)
    }

    try {
      const version = await repo.append(boardId, board.version, batch, fingerprint, checked.result)
      ctx.onApplied?.(batch, version)
      return { version, duplicate: false }
    } catch (err) {
      if (err instanceof DuplicateBatchError) {
        // The same batch id won a race with us. Report it like any re-send.
        const winner = await repo.findBatch(boardId, batch.batchId)
        if (!winner) throw new Error(`batch ${batch.batchId} reported as duplicate but not found in the op log`)
        return resend(winner.version, winner.fingerprint, fingerprint, batch.batchId)
      }
      if (err instanceof VersionConflictError && attempt < maxAttempts) continue
      if (err instanceof VersionConflictError) {
        throw new HttpError('conflict', 'board is busy, try again')
      }
      throw err
    }
  }
}

const isStateDependent = (e: BatchError) => e.opIndex !== null && STATE_DEPENDENT.has(e.code)

function resend(version: number, stored: string, incoming: string, batchId: string): SubmitOpsResult {
  if (stored !== incoming) {
    throw new HttpError('invalid_input', `batchId ${batchId} was already used for different ops; use a new batchId`)
  }
  return { version, duplicate: true }
}

/**
 * Identity of a batch's content: author type + ops. Key order is normalized so
 * the same ops serialized differently still match.
 */
function fingerprintOf(batch: OpBatch): string {
  return createHash('sha256')
    .update(stableStringify({ authorType: batch.author?.type ?? null, ops: batch.ops }))
    .digest('hex')
}

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

const BATCH_KEYS = ['batchId', 'schemaVersion', 'boardId', 'author', 'ops', 'state', 'baseVersion', 'createdAt'] as const

/**
 * Shape checks the shared validator doesn't own (URL/body agreement, state, author),
 * and a copy with only the known OpBatch fields so nothing extra reaches the op log.
 */
function normalize(input: unknown, boardId: string, userId: string): OpBatch {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new HttpError('invalid_input', 'body must be an op batch object')
  }
  const raw = input as Record<string, unknown>
  const batch = Object.fromEntries(BATCH_KEYS.filter((k) => k in raw).map((k) => [k, raw[k]])) as unknown as OpBatch
  if (batch.boardId !== boardId) throw new HttpError('invalid_input', 'batch.boardId does not match the board in the URL')
  if (batch.state !== 'applied') throw new HttpError('invalid_input', "only batches with state 'applied' can be saved")
  if (typeof batch.batchId !== 'string') throw new HttpError('invalid_input', 'batch needs a batchId')

  const author = batch.author as unknown
  if (typeof author === 'object' && author !== null && (author as { type?: unknown }).type === 'user') {
    batch.author = { type: 'user', id: userId }
  }
  // TODO(B1.x): `ai` / `import` authors are taken from the client for now. When ai_jobs exist,
  // verify the job id belongs to this user and board before acceptance metrics rely on it.
  return batch
}
