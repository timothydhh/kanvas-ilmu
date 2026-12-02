import type { OpBatch } from '../../../src/shared/ops'
import type { BoardSnapshot } from '../../../src/shared/types'

/** A board as stored: current snapshot plus the version it is at. */
export interface StoredBoard {
  id: string
  /** Increments by one for every applied batch. A new board is at version 0. */
  version: number
  snapshot: BoardSnapshot
}

/** Thrown by `append` when the board moved past `expectedVersion` (another write won the race). */
export class VersionConflictError extends Error {
  constructor(
    public readonly boardId: string,
    public readonly expectedVersion: number,
  ) {
    super(`board ${boardId} is no longer at version ${expectedVersion}`)
    this.name = 'VersionConflictError'
  }
}

/** Thrown by `append` when a batch with the same id was already stored for this board. */
export class DuplicateBatchError extends Error {
  constructor(
    public readonly boardId: string,
    public readonly batchId: string,
  ) {
    super(`batch ${batchId} was already applied to board ${boardId}`)
    this.name = 'DuplicateBatchError'
  }
}

/**
 * Storage for boards and their op log (PRD v0.2 F2/F3).
 *
 * The Postgres implementation maps directly onto this:
 *   - `append` = one transaction: `UPDATE boards SET version = version + 1, snapshot = $s
 *     WHERE id = $id AND version = $expected` (0 rows → VersionConflictError), then
 *     `INSERT INTO op_batches` with UNIQUE (board_id, batch_id) (violation → DuplicateBatchError).
 */
export interface BoardRepo {
  getBoard(boardId: string): Promise<StoredBoard | null>
  /** Version the board reached when this batch was applied, or null if it never was. */
  findBatchVersion(boardId: string, batchId: string): Promise<number | null>
  /**
   * Atomically store `batch` in the op log, replace the snapshot, and bump the
   * version from `expectedVersion` to `expectedVersion + 1`. Returns the new version.
   */
  append(boardId: string, expectedVersion: number, batch: OpBatch, snapshot: BoardSnapshot): Promise<number>
}

interface MemoryBoard extends StoredBoard {
  /** batchId → version it produced. */
  batches: Map<string, number>
  log: OpBatch[]
}

/** In-memory BoardRepo for tests and local development. Not for production. */
export class InMemoryBoardRepo implements BoardRepo {
  private boards = new Map<string, MemoryBoard>()

  /** Test/dev helper: create a board at version 0. */
  create(boardId: string, snapshot: BoardSnapshot = { clusters: [], nodes: [], edges: [] }): void {
    this.boards.set(boardId, { id: boardId, version: 0, snapshot: structuredClone(snapshot), batches: new Map(), log: [] })
  }

  /** Test helper: the stored op log, oldest first. */
  log(boardId: string): readonly OpBatch[] {
    return this.boards.get(boardId)?.log ?? []
  }

  async getBoard(boardId: string): Promise<StoredBoard | null> {
    const b = this.boards.get(boardId)
    return b ? { id: b.id, version: b.version, snapshot: structuredClone(b.snapshot) } : null
  }

  async findBatchVersion(boardId: string, batchId: string): Promise<number | null> {
    return this.boards.get(boardId)?.batches.get(batchId) ?? null
  }

  async append(boardId: string, expectedVersion: number, batch: OpBatch, snapshot: BoardSnapshot): Promise<number> {
    const b = this.boards.get(boardId)
    if (!b || b.version !== expectedVersion) throw new VersionConflictError(boardId, expectedVersion)
    if (b.batches.has(batch.batchId)) throw new DuplicateBatchError(boardId, batch.batchId)
    b.version += 1
    b.snapshot = structuredClone(snapshot)
    b.batches.set(batch.batchId, b.version)
    b.log.push(structuredClone(batch))
    return b.version
  }
}
