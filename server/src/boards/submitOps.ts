import { checkBatch } from '../../../src/shared/ops'
import type { OpBatch } from '../../../src/shared/ops'
import { HttpError } from '../errors'
import { DuplicateBatchError, VersionConflictError } from './repo'
import type { BoardRepo } from './repo'

/** Same shape as `SubmitOpsResult` in src/shared/api.ts (C-2). */
export interface SubmitOpsResult {
  /** Board version after this batch. */
  version: number
  /** True when this batch id had already been applied (a re-send). Nothing changed. */
  duplicate: boolean
}

export interface SubmitOpsContext {
  repo: BoardRepo
  /** Authenticated user making the request. */
  userId: string
  /** How many times to retry when another write lands between our read and our append. */
  maxAttempts?: number
}

/**
 * Persist one op batch to a board (Track B B0.4, B0.5).
 *
 * - Idempotent: re-sending a batch id that was already applied returns its version with `duplicate: true`.
 * - Validated with the shared `checkBatch`, so client and server agree on what is valid.
 * - Ops address nodes by id, so a batch made at an older `baseVersion` is accepted if it is still
 *   valid against the current board. If it isn't, the error is `conflict` (retryable: the client
 *   should rebase), not `invalid_batch`.
 * - A `user` author is always replaced by the authenticated user. `ai` and `import` authors keep
 *   their job id (their jobs are verified when those endpoints exist).
 *
 * Authorization (can this user edit this board?) is checked by the caller before this runs.
 */
export async function submitOps(ctx: SubmitOpsContext, boardId: string, input: unknown): Promise<SubmitOpsResult> {
  const { repo, userId, maxAttempts = 3 } = ctx
  const batch = normalize(input, boardId, userId)

  for (let attempt = 1; ; attempt++) {
    // Checked on every attempt: after losing a race, the winner may have been this same batch.
    const already = await repo.findBatchVersion(boardId, batch.batchId)
    if (already !== null) return { version: already, duplicate: true }

    const board = await repo.getBoard(boardId)
    if (!board) throw new HttpError('not_found', `board ${boardId} not found`)
    if (batch.baseVersion > board.version) {
      throw new HttpError('invalid_input', `baseVersion ${batch.baseVersion} is ahead of the board (version ${board.version})`)
    }

    const checked = checkBatch(board.snapshot, batch)
    if (!checked.ok) {
      // Valid when it was made, but the board moved underneath it: ask the client to rebase.
      if (batch.baseVersion < board.version) {
        throw new HttpError('conflict', `batch no longer applies to board version ${board.version}`, checked.errors)
      }
      throw new HttpError('invalid_batch', 'batch failed validation', checked.errors)
    }

    try {
      const version = await repo.append(boardId, board.version, batch, checked.result)
      return { version, duplicate: false }
    } catch (err) {
      if (err instanceof DuplicateBatchError) {
        // Same batch id won a race with us. Report it like any re-send.
        const v = await repo.findBatchVersion(boardId, batch.batchId)
        return { version: v ?? board.version, duplicate: true }
      }
      if (err instanceof VersionConflictError && attempt < maxAttempts) continue
      if (err instanceof VersionConflictError) {
        throw new HttpError('conflict', 'board is busy, try again')
      }
      throw err
    }
  }
}

/** Shape checks the shared validator doesn't own: URL/body agreement, state, and author. */
function normalize(input: unknown, boardId: string, userId: string): OpBatch {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new HttpError('invalid_input', 'body must be an op batch object')
  }
  const batch = { ...(input as Record<string, unknown>) } as unknown as OpBatch
  if (batch.boardId !== boardId) throw new HttpError('invalid_input', 'batch.boardId does not match the board in the URL')
  if (batch.state !== 'applied') throw new HttpError('invalid_input', "only batches with state 'applied' can be saved")
  if (typeof batch.batchId !== 'string') throw new HttpError('invalid_input', 'batch needs a batchId')

  const author = batch.author as unknown
  if (typeof author === 'object' && author !== null && (author as { type?: unknown }).type === 'user') {
    batch.author = { type: 'user', id: userId }
  }
  return batch
}
