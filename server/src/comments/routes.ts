import type { Hono } from 'hono'
import { z } from 'zod'
import type { NodeCommentRecord, Role } from '../../../src/shared/api'
import type { AppEnv } from '../app'
import type { requireUser } from '../auth'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'

/**
 * Comments pinned to nodes (U26, C-2 `comments`, K7, #141):
 *   GET    /boards/:id/comments                       (viewer and up)    → NodeCommentRecord[], oldest first
 *   POST   /boards/:id/comments  {nodeId,text,parentId?} (commenter and up) → NodeCommentRecord
 *   PATCH  /comments/:id         {resolved} (commenter and up) | {text} (author) → NodeCommentRecord
 *   DELETE /comments/:id                              (author, or the project owner) → 204
 * Someone who can't see the board gets 404, never 403, so ids don't leak.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 }
const Text = z.string().trim().min(1).max(4000)
const NewComment = z.object({ nodeId: z.string().min(1).max(200), text: Text, parentId: z.string().regex(UUID).optional() }).strict()
const Patch = z.union([z.object({ resolved: z.boolean() }).strict(), z.object({ text: Text }).strict()])

type Row = {
  id: string; board_id: string; node_id: string; parent_id: string | null; author_id: string; author_name: string | null
  text: string; resolved: boolean; created_at: unknown; updated_at: unknown
}
const SELECT = `select c.id, c.board_id, c.node_id, c.parent_id, c.author_id, coalesce(p.nickname, p.name) as author_name,
  c.text, c.resolved, c.created_at, c.updated_at
  from node_comments c left join profiles p on p.id = c.author_id`

const toRecord = (r: Row): NodeCommentRecord => ({
  id: r.id,
  boardId: r.board_id,
  nodeId: r.node_id,
  ...(r.parent_id ? { parentId: r.parent_id } : {}),
  author: { userId: r.author_id, displayName: r.author_name || 'Someone' },
  text: r.text,
  resolved: r.resolved,
  createdAt: new Date(r.created_at as string).toISOString(),
  updatedAt: new Date(r.updated_at as string).toISOString(),
})

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body)
  if (!r.success) {
    const i = r.error.issues[0]
    throw new HttpError('invalid_input', `${i.path.join('.') || 'body'}: ${i.message}`)
  }
  return r.data
}

export function registerCommentRoutes(app: Hono<AppEnv>, auth: ReturnType<typeof requireUser>, sql: Sql | null) {
  const db = () => {
    if (!sql) throw new HttpError('offline', 'the database is not configured on this server', undefined, 503)
    return sql
  }
  /** The caller's role on the board's project; 404 when they have none (or the board doesn't exist). */
  async function boardRole(boardId: string, userId: string): Promise<Role> {
    if (!UUID.test(boardId)) throw new HttpError('not_found', 'board not found')
    const { rows } = await db().query<{ role: Role | null }>(`select public.project_role_of(public.board_project($1::uuid), $2::uuid) as role`, [boardId, userId])
    if (!rows[0]?.role) throw new HttpError('not_found', 'board not found')
    return rows[0].role
  }
  const atLeast = (role: Role, min: Role, what: string) => {
    if (RANK[role] < RANK[min]) throw new HttpError('forbidden', `only a ${min} or above can ${what}`)
  }
  async function loadComment(id: string, userId: string): Promise<{ row: Row; role: Role }> {
    if (!UUID.test(id)) throw new HttpError('not_found', 'comment not found')
    const { rows } = await db().query<Row>(`${SELECT} where c.id = $1`, [id])
    if (!rows[0]) throw new HttpError('not_found', 'comment not found')
    const role = await boardRole(rows[0].board_id, userId).catch(() => {
      throw new HttpError('not_found', 'comment not found')
    })
    return { row: rows[0], role }
  }

  app.get('/boards/:id/comments', auth, async (c) => {
    const boardId = c.req.param('id')
    await boardRole(boardId, c.get('user').id)
    const { rows } = await db().query<Row>(`${SELECT} where c.board_id = $1 order by c.created_at, c.id`, [boardId])
    return c.json(rows.map(toRecord))
  })

  app.post('/boards/:id/comments', auth, async (c) => {
    const boardId = c.req.param('id')
    const user = c.get('user')
    atLeast(await boardRole(boardId, user.id), 'commenter', 'comment')
    const input = parse(NewComment, await c.req.json().catch(() => null))
    let parentId: string | null = null
    if (input.parentId) {
      const { rows } = await db().query<{ id: string; parent_id: string | null; node_id: string }>(
        `select id, parent_id, node_id from node_comments where id = $1 and board_id = $2`, [input.parentId, boardId])
      if (!rows[0]) throw new HttpError('invalid_input', 'parentId: no such comment on this board')
      if (rows[0].node_id !== input.nodeId) throw new HttpError('invalid_input', 'parentId: that comment is on another node')
      parentId = rows[0].parent_id ?? rows[0].id
    }
    const { rows } = await db().query<{ id: string }>(
      `insert into node_comments (board_id, node_id, parent_id, author_id, text) values ($1, $2, $3, $4, $5) returning id`,
      [boardId, input.nodeId, parentId, user.id, input.text],
    )
    const out = await db().query<Row>(`${SELECT} where c.id = $1`, [rows[0].id])
    return c.json(toRecord(out.rows[0]), 201)
  })

  app.patch('/comments/:id', auth, async (c) => {
    const user = c.get('user')
    const { row, role } = await loadComment(c.req.param('id'), user.id)
    const patch = parse(Patch, await c.req.json().catch(() => null))
    if ('resolved' in patch) {
      atLeast(role, 'commenter', 'resolve a thread')
      await db().query(`update node_comments set resolved = $2 where id = $1`, [row.id, patch.resolved])
    } else {
      if (row.author_id !== user.id) throw new HttpError('forbidden', 'you can only edit your own comments')
      atLeast(role, 'commenter', 'edit a comment')
      await db().query(`update node_comments set text = $2 where id = $1`, [row.id, patch.text])
    }
    const out = await db().query<Row>(`${SELECT} where c.id = $1`, [row.id])
    return c.json(toRecord(out.rows[0]))
  })

  app.delete('/comments/:id', auth, async (c) => {
    const user = c.get('user')
    const { row, role } = await loadComment(c.req.param('id'), user.id)
    if (row.author_id !== user.id && role !== 'owner') throw new HttpError('forbidden', 'you can only delete your own comments')
    await db().query(`delete from node_comments where id = $1`, [row.id])
    return c.body(null, 204)
  })
}
