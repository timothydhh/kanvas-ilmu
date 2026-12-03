import type { BoardWithContent, Role } from '../../../src/shared/api'
import type { OpBatch } from '../../../src/shared/ops'
import type { BoardSnapshot, MasteryStatus } from '../../../src/shared/types'
import { isDbError, type Sql } from '../db/sql'
import { HttpError } from '../errors'
import { DuplicateBatchError, VersionConflictError, type BoardRepo, type StoredBatch, type StoredBoard } from './repo'

const RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 }

/** The caller's role on the board's project, or null if they aren't a member (or the board doesn't exist). */
export async function roleOnBoard(sql: Sql, boardId: string, userId: string): Promise<Role | null> {
  const { rows } = await sql.query<{ role: Role | null }>(
    `select public.project_role_of(public.board_project($1::uuid), $2::uuid) as role`,
    [boardId, userId],
  )
  return rows[0]?.role ?? null
}

/**
 * Throws unless the caller has at least `min` on the board. Non-members get `not_found`
 * (so board ids don't leak); members below `min` get `forbidden`.
 */
export async function requireBoardRole(sql: Sql, boardId: string, userId: string, min: Role): Promise<Role> {
  if (!isUuid(boardId)) throw new HttpError('not_found', 'board not found')
  const role = await roleOnBoard(sql, boardId, userId)
  if (!role) throw new HttpError('not_found', 'board not found')
  if (RANK[role] < RANK[min]) throw new HttpError('forbidden', `this needs the ${min} role`)
  return role
}

/** `GET /boards/:id`: the board plus the caller's private mastery (C-2 `BoardWithContent`). */
export async function loadBoard(sql: Sql, boardId: string, userId: string): Promise<BoardWithContent> {
  const { rows } = await sql.query<{ id: string; project_id: string; name: string; version: number; updated_at: Date | string; snapshot: BoardSnapshot }>(
    `select id, project_id, name, version, updated_at, snapshot from public.boards where id = $1`,
    [boardId],
  )
  const b = rows[0]
  if (!b) throw new HttpError('not_found', 'board not found')
  const progress = await sql.query<{ node_id: string; status: MasteryStatus }>(
    `select node_id, status from public.user_node_progress where user_id = $1 and board_id = $2`,
    [userId, boardId],
  )
  return {
    id: b.id,
    projectId: b.project_id,
    name: b.name,
    version: b.version,
    updatedAt: new Date(b.updated_at).toISOString(),
    snapshot: b.snapshot,
    progress: Object.fromEntries(progress.rows.map((r) => [r.node_id, r.status])),
  }
}

/**
 * `BoardRepo` over Postgres (#11's interface). Writes go through `append_op_batch`
 * (#12), which re-checks the user's role, bumps the version with an optimistic lock,
 * and appends to the op log in one transaction.
 */
export class PostgresBoardRepo implements BoardRepo {
  constructor(
    private readonly sql: Sql,
    /** The authenticated user the writes are made for. */
    private readonly userId: string,
  ) {}

  async getBoard(boardId: string): Promise<StoredBoard | null> {
    const { rows } = await this.sql.query<{ id: string; version: number; snapshot: BoardSnapshot }>(
      `select id, version, snapshot from public.boards where id = $1`,
      [boardId],
    )
    return rows[0] ?? null
  }

  async findBatch(boardId: string, batchId: string): Promise<StoredBatch | null> {
    const { rows } = await this.sql.query<StoredBatch>(
      `select version, fingerprint from public.op_batches where board_id = $1 and batch_id = $2`,
      [boardId, batchId],
    )
    return rows[0] ?? null
  }

  async append(boardId: string, expectedVersion: number, batch: OpBatch, fingerprint: string, snapshot: BoardSnapshot): Promise<number> {
    try {
      const { rows } = await this.sql.query<{ v: number }>(
        `select public.append_op_batch($1, $2, $3, $4::jsonb, $5, $6::jsonb) as v`,
        [this.userId, boardId, expectedVersion, JSON.stringify(batch), fingerprint, JSON.stringify(snapshot)],
      )
      return rows[0].v
    } catch (e) {
      if (isDbError(e)) {
        if (/version_conflict/.test(e.message)) throw new VersionConflictError(boardId, expectedVersion)
        if (e.code === '23505' || /duplicate key/.test(e.message)) throw new DuplicateBatchError(boardId, batch.batchId)
        if (e.code === '42501' || /forbidden/.test(e.message)) throw new HttpError('forbidden', 'this needs the editor role')
      }
      throw e
    }
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (s: string) => UUID.test(s)
