import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app'
import type { VerifyToken } from '../auth'
import { loadConfig } from '../config'
import { HttpError } from '../errors'
import { createTestDb, type TestDb } from '../db/testDb'
import type { Op, OpBatch } from '../../../src/shared/ops'

/** End to end through HTTP: auth → role check → submitOps → append_op_batch on PGlite with the real migration. */

const ALICE = '00000000-0000-0000-0000-0000000000a1' // owner
const CAROL = '00000000-0000-0000-0000-0000000000c1' // editor
const BOB = '00000000-0000-0000-0000-0000000000b1' // viewer
const DAVE = '00000000-0000-0000-0000-0000000000d1' // not a member

let t: TestDb
let boardId: string
let seq = 0

/** Test tokens are just the user id. */
const verifyToken: VerifyToken = async (token) => {
  if (![ALICE, CAROL, BOB, DAVE].includes(token)) throw new HttpError('unauthorized', 'invalid access token')
  return { id: token, email: null, token }
}
const config = loadConfig({ NODE_ENV: 'test' })
const app = () => createApp(config, { verifyToken, sql: t.sql })

const addNode = (id: string): Op => ({ op: 'add_node', id, clusterId: null, kind: 'concept', title: `Node ${id}`, x: 10, y: 10 })
const batch = (ops: Op[], over: Partial<OpBatch> = {}): OpBatch => ({
  batchId: `b-${++seq}`, schemaVersion: 1, boardId, author: { type: 'user', id: 'whoever' }, ops, state: 'applied', baseVersion: 0,
  createdAt: '2026-12-03T10:00:00Z', ...over,
})

const get = (user: string | null, id = boardId) => app().request(`/boards/${id}`, { headers: user ? { Authorization: `Bearer ${user}` } : {} })
const post = (user: string, body: unknown, id = boardId) =>
  app().request(`/boards/${id}/ops`, { method: 'POST', headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const json = async (res: Response) => (await res.json()) as Record<string, unknown>

beforeAll(async () => {
  t = await createTestDb()
  for (const [id, email] of [[ALICE, 'alice@x.co'], [CAROL, 'carol@x.co'], [BOB, 'bob@x.co'], [DAVE, 'dave@x.co']]) await t.addUser(id, email)
  const ws = (await t.sql.query<{ id: string }>(`select id from workspaces where created_by = $1`, [ALICE])).rows[0].id
  const p = (await t.sql.query<{ id: string }>(`insert into projects (workspace_id, name, type, created_by) values ($1, 'NLP', 'study', $2) returning id`, [ws, ALICE])).rows[0].id
  await t.sql.query(`insert into project_members (project_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')`, [p, CAROL, BOB])
  boardId = (await t.sql.query<{ id: string }>(`insert into boards (project_id, name) values ($1, 'Main') returning id`, [p])).rows[0].id
  await t.sql.query(`insert into user_node_progress (user_id, board_id, node_id, status) values ($1, $2, 'n0', 'mastered'), ($3, $2, 'n0', 'learning')`, [BOB, boardId, CAROL])
})

describe('GET /boards/:id', () => {
  it('returns the board and only the caller\'s own progress', async () => {
    const res = await get(BOB)
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body).toMatchObject({ id: boardId, name: 'Main', version: 0, snapshot: { clusters: [], nodes: [], edges: [] }, progress: { n0: 'mastered' } })
    expect(typeof body.updatedAt).toBe('string')
  })

  it('hides boards from non-members and unknown ids behind 404, and needs a session', async () => {
    expect((await get(DAVE)).status).toBe(404)
    expect((await get(ALICE, '00000000-0000-0000-0000-000000000000')).status).toBe(404)
    expect((await get(ALICE, 'not-a-uuid')).status).toBe(404)
    expect((await get(null)).status).toBe(401)
  })
})

describe('POST /boards/:id/ops', () => {
  it('saves an editor\'s batch, bumps the version, and records the real author', async () => {
    const res = await post(CAROL, batch([addNode('n1')]))
    expect(res.status).toBe(200)
    expect(await json(res)).toEqual({ version: 1, duplicate: false })
    const board = await json(await get(BOB))
    expect(board.version).toBe(1)
    expect((board.snapshot as { nodes: { id: string }[] }).nodes.map((n) => n.id)).toEqual(['n1'])
    const log = await t.sql.query(`select version, author_type, author_id from op_batches where board_id = $1`, [boardId])
    expect(log.rows).toEqual([{ version: 1, author_type: 'user', author_id: CAROL }])
  })

  it('rejects viewers with 403 and outsiders with 404', async () => {
    expect((await post(BOB, batch([addNode('v1')], { baseVersion: 1 }))).status).toBe(403)
    expect((await post(DAVE, batch([addNode('d1')], { baseVersion: 1 }))).status).toBe(404)
  })

  it('treats a re-send as a duplicate and a reused id with new ops as invalid', async () => {
    const b = batch([addNode('n2')], { baseVersion: 1 })
    expect(await json(await post(CAROL, b))).toEqual({ version: 2, duplicate: false })
    expect(await json(await post(CAROL, b))).toEqual({ version: 2, duplicate: true })
    const reused = await post(CAROL, { ...b, ops: [addNode('other')] })
    expect(reused.status).toBe(400)
    expect(await json(reused)).toMatchObject({ code: 'invalid_input' })
  })

  it('returns validation errors as batchErrors (422)', async () => {
    const res = await post(CAROL, batch([{ op: 'delete_node', id: 'missing' }], { baseVersion: 2 }))
    expect(res.status).toBe(422)
    expect(await json(res)).toMatchObject({ code: 'invalid_batch', retryable: false, batchErrors: [expect.objectContaining({ code: 'missing_node' })] })
  })

  it('applies a stale batch that still fits, and answers 409 when the board moved under it', async () => {
    expect(await json(await post(ALICE, batch([addNode('n3')], { baseVersion: 0 })))).toEqual({ version: 3, duplicate: false })
    await post(ALICE, batch([{ op: 'delete_node', id: 'n3' }], { baseVersion: 3 }))
    const res = await post(CAROL, batch([{ op: 'update_node', id: 'n3', patch: { title: 'gone' } }], { baseVersion: 3 }))
    expect(res.status).toBe(409)
    expect(await json(res)).toMatchObject({ code: 'conflict', retryable: true })
  })

  it('handles two editors saving at the same time', async () => {
    const v = ((await json(await get(ALICE))).version as number)
    const [a, c] = await Promise.all([post(ALICE, batch([addNode('pa')], { baseVersion: v })), post(CAROL, batch([addNode('pc')], { baseVersion: v }))])
    const versions = [(await json(a)).version, (await json(c)).version].sort()
    expect(versions).toEqual([v + 1, v + 2])
    const ids = ((await json(await get(BOB))).snapshot as { nodes: { id: string }[] }).nodes.map((n) => n.id)
    expect(ids).toEqual(expect.arrayContaining(['pa', 'pc']))
  })

  it('answers 503 when no database is configured', async () => {
    const res = await createApp(config, { verifyToken, sql: null }).request(`/boards/${boardId}`, { headers: { Authorization: `Bearer ${ALICE}` } })
    expect(res.status).toBe(503)
  })
})

describe('board list, create, rename, progress (C-2 boards, for B1.1)', () => {
  const req = (user: string | null, method: string, path: string, body?: unknown) =>
    app().request(path, {
      method,
      headers: { ...(user ? { Authorization: `Bearer ${user}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
  const projectOf = async () => (await t.sql.query<{ project_id: string }>(`select project_id from boards where id = $1`, [boardId])).rows[0].project_id

  it('lists boards to viewers, creates for editors only, and validates names', async () => {
    const p = await projectOf()
    expect((await req(DAVE, 'GET', `/projects/${p}/boards`)).status).toBe(404)
    expect((await req(BOB, 'POST', `/projects/${p}/boards`, { name: 'Week 2' })).status).toBe(403)
    const made = await req(CAROL, 'POST', `/projects/${p}/boards`, { name: '  Week 2  ' })
    expect(made.status).toBe(201)
    expect(await json(made)).toMatchObject({ projectId: p, name: 'Week 2', version: 0 })
    expect((await req(CAROL, 'POST', `/projects/${p}/boards`, { name: '   ' })).status).toBe(400)
    expect((await req(CAROL, 'POST', `/projects/${p}/boards`, { name: 'x'.repeat(101) })).status).toBe(400)
    const list = (await (await req(BOB, 'GET', `/projects/${p}/boards`)).json()) as { name: string }[]
    expect(list.map((b) => b.name)).toEqual(['Main', 'Week 2'])
    expect((await req(ALICE, 'GET', `/projects/not-a-uuid/boards`)).status).toBe(404)
  })

  it('renames for editors; viewers 403, outsiders 404', async () => {
    const p = await projectOf()
    const b = (await (await req(ALICE, 'POST', `/projects/${p}/boards`, { name: 'Draft' })).json()) as { id: string; updatedAt: string }
    expect((await req(BOB, 'PATCH', `/boards/${b.id}`, { name: 'Nope' })).status).toBe(403)
    expect((await req(DAVE, 'PATCH', `/boards/${b.id}`, { name: 'Nope' })).status).toBe(404)
    const renamed = await req(CAROL, 'PATCH', `/boards/${b.id}`, { name: 'Final' })
    expect(await json(renamed)).toMatchObject({ id: b.id, name: 'Final' })
  })

  it('keeps private progress for any member, only on nodes that exist, with a known status', async () => {
    expect((await post(CAROL, batch([addNode('px')]))).status).toBe(200)
    expect((await req(BOB, 'PUT', `/boards/${boardId}/progress/px`, { status: 'learning' })).status).toBe(204)
    expect((await req(BOB, 'PUT', `/boards/${boardId}/progress/px`, { status: 'mastered' })).status).toBe(204)
    expect((await req(BOB, 'PUT', `/boards/${boardId}/progress/nope`, { status: 'mastered' })).status).toBe(404)
    expect((await req(BOB, 'PUT', `/boards/${boardId}/progress/px`, { status: 'expert' })).status).toBe(400)
    expect((await req(DAVE, 'PUT', `/boards/${boardId}/progress/px`, { status: 'new' })).status).toBe(404)
    expect((await json(await get(BOB))).progress).toMatchObject({ px: 'mastered' })
    expect((await json(await get(CAROL))).progress).not.toHaveProperty('px') // private to Bob
  })

  it('lets browsers send PUT (CORS preflight)', async () => {
    const res = await createApp(loadConfig({ NODE_ENV: 'test', CORS_ORIGINS: 'http://localhost:5173' }), { verifyToken, sql: t.sql }).request(`/boards/${boardId}/progress/px`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'PUT' },
    })
    expect(res.headers.get('access-control-allow-methods')).toContain('PUT')
  })
})

describe('live channel (U25)', () => {
  it('broadcasts each newly saved batch with its version, once, and not re-sends or rejected batches', async () => {
    const sent: { boardId: string; version: number; batchId: string }[] = []
    const live = createApp(config, { verifyToken, sql: t.sql, broadcast: async (id, e) => void sent.push({ boardId: id, version: e.version, batchId: e.batch.batchId }) })
    const send = (body: unknown) =>
      live.request(`/boards/${boardId}/ops`, { method: 'POST', headers: { Authorization: `Bearer ${CAROL}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const version = (await json(await get(CAROL))).version as number
    const b = batch([addNode('live-1')], { baseVersion: version })
    expect(await json(await send(b))).toEqual({ version: version + 1, duplicate: false })
    expect(await json(await send(b))).toEqual({ version: version + 1, duplicate: true })
    expect((await send(batch([{ op: 'delete_node', id: 'missing' }], { baseVersion: version + 1 }))).status).toBe(422)
    expect(sent).toEqual([{ boardId, version: version + 1, batchId: b.batchId }])
  })
})
