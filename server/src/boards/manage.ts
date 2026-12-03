import type { Board, Role } from '../../../src/shared/api'
import type { MasteryStatus } from '../../../src/shared/types'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'
import { requireBoardRole } from './pgRepo'

/**
 * The rest of C-2 `boards` (B1.1 prerequisites): list, create, rename, setProgress.
 * Same rules as the mock API: viewers list, editors create and rename, any member keeps their
 * own (private) progress on nodes that exist.
 */

const RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MASTERY: readonly MasteryStatus[] = ['new', 'learning', 'mastered', 'review']

type Row = { id: string; project_id: string; name: string; version: number; updated_at: unknown }
const COLS = 'id, project_id, name, version, updated_at'
const toBoard = (r: Row): Board => ({ id: r.id, projectId: r.project_id, name: r.name, version: r.version, updatedAt: new Date(r.updated_at as string).toISOString() })

/** Trimmed, 1–100 characters (the mock's rule; the column allows 200). */
export function cleanBoardName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : ''
  if (!n) throw new HttpError('invalid_input', "Board name can't be empty")
  if ([...n].length > 100) throw new HttpError('invalid_input', 'Board name is too long (max 100)')
  return n
}

async function requireProjectRole(sql: Sql, projectId: string, userId: string, min: Role) {
  if (!UUID.test(projectId)) throw new HttpError('not_found', 'project not found')
  const { rows } = await sql.query<{ role: Role | null }>(`select public.project_role_of($1::uuid, $2::uuid) as role`, [projectId, userId])
  const role = rows[0]?.role
  if (!role) throw new HttpError('not_found', 'project not found')
  if (RANK[role] < RANK[min]) throw new HttpError('forbidden', `this needs the ${min} role`)
}

export async function listBoards(sql: Sql, userId: string, projectId: string): Promise<Board[]> {
  await requireProjectRole(sql, projectId, userId, 'viewer')
  const { rows } = await sql.query<Row>(`select ${COLS} from boards where project_id = $1 order by created_at, id`, [projectId])
  return rows.map(toBoard)
}

export async function createBoard(sql: Sql, userId: string, projectId: string, name: unknown): Promise<Board> {
  await requireProjectRole(sql, projectId, userId, 'editor')
  const { rows } = await sql.query<Row>(`insert into boards (project_id, name) values ($1, $2) returning ${COLS}`, [projectId, cleanBoardName(name)])
  return toBoard(rows[0])
}

export async function renameBoard(sql: Sql, userId: string, boardId: string, name: unknown): Promise<Board> {
  await requireBoardRole(sql, boardId, userId, 'editor')
  const { rows } = await sql.query<Row>(`update boards set name = $2 where id = $1 returning ${COLS}`, [boardId, cleanBoardName(name)])
  return toBoard(rows[0])
}

export async function setProgress(sql: Sql, userId: string, boardId: string, nodeId: string, status: unknown): Promise<void> {
  await requireBoardRole(sql, boardId, userId, 'viewer')
  if (!MASTERY.includes(status as MasteryStatus)) throw new HttpError('invalid_input', 'Unknown mastery status')
  const { rows } = await sql.query(
    `select 1 from boards b, jsonb_array_elements(b.snapshot->'nodes') n where b.id = $1 and n->>'id' = $2 limit 1`,
    [boardId, nodeId],
  )
  if (!rows[0]) throw new HttpError('not_found', 'Node not found')
  await sql.query(
    `insert into user_node_progress (user_id, board_id, node_id, status) values ($1, $2, $3, $4)
     on conflict (user_id, board_id, node_id) do update set status = excluded.status, updated_at = now()`,
    [userId, boardId, nodeId, status],
  )
}
