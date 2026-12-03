import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import type { AiStreamEvent } from '../../src/shared/ai'
import { FakeModelAdapter } from './ai/fakeModel'
import { createApp } from './app'
import type { VerifyToken } from './auth'
import { loadConfig } from './config'
import { createTestDb, type TestDb } from './db/testDb'
import { HttpError } from './errors'
import { memoryStorage } from './files/storage'
import { monthlyUsage } from './quota/quota'

/** `/ai/*` mounted in the real app (B1.6): auth, quota, NDJSON, on the Postgres C-4 ports. */

let t: TestDb
const users = new Set<string>()
const verifyToken: VerifyToken = async (token) => {
  if (!users.has(token)) throw new HttpError('unauthorized', 'invalid access token')
  return { id: token, email: null, token }
}
let clock = new Date('2026-12-20T10:00:00Z')

const appWith = (env: Record<string, string> = {}) =>
  createApp(loadConfig({ NODE_ENV: 'test', ...env }), { verifyToken, sql: t.sql, storage: memoryStorage(), aiModel: new FakeModelAdapter(), now: () => clock })

async function newUserWithBoard() {
  const id = randomUUID()
  await t.addUser(id, `${id}@x.co`)
  users.add(id)
  const ws = (await t.sql.query<{ id: string }>(`select workspace_id as id from workspace_members where user_id = $1`, [id])).rows[0].id
  const p = (await t.sql.query<{ id: string }>(`insert into projects (workspace_id, name, type, created_by) values ($1, 'Bio', 'study', $2) returning id`, [ws, id])).rows[0].id
  const b = (await t.sql.query<{ id: string }>(`select id from boards where project_id = $1`, [p])).rows[0]?.id
  const boardId = b ?? (await t.sql.query<{ id: string }>(`insert into boards (project_id, name) values ($1, 'Main') returning id`, [p])).rows[0].id
  return { user: id, boardId }
}

const importJob = (boardId: string) => ({ kind: 'import_markdown', boardId, baseVersion: 0, markdown: '# Cells\n- Nucleus\n- Membrane' })

function post(app: ReturnType<typeof appWith>, body: unknown, user?: string) {
  return app.request('/ai/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${user}` } : {}) },
    body: JSON.stringify(body),
  })
}
const events = async (res: Response) => (await res.text()).trim().split('\n').map((l) => JSON.parse(l) as AiStreamEvent)

beforeAll(async () => {
  t = await createTestDb()
})

describe('/ai mounted in the app (B1.6)', () => {
  it('needs sign-in, with the C-2 error shape', async () => {
    const { boardId } = await newUserWithBoard()
    const res = await post(appWith(), importJob(boardId))
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ kind: 'api_error', code: 'unauthorized' })
  })

  it('streams NDJSON for a signed-in editor and records the job', async () => {
    const { user, boardId } = await newUserWithBoard()
    const res = await post(appWith(), importJob(boardId), user)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/x-ndjson')
    const evs = await events(res)
    expect(evs[0].type).toBe('job')
    expect(evs.at(-1)?.type).toBe('done')
    const jobs = await t.sql.query<{ status: string }>(`select status from ai_jobs where user_id = $1`, [user])
    expect(jobs.rows.map((r) => r.status)).toEqual(['done'])
  })

  it("hides boards from people who aren't members (plain 404 before the stream)", async () => {
    const { boardId } = await newUserWithBoard()
    const other = await newUserWithBoard()
    const res = await post(appWith(), importJob(boardId), other.user)
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ code: 'not_found' })
  })

  it('applies the monthly quota to model jobs, skips Markdown import, resets next month, and exempts BYOK users', async () => {
    const app = appWith({ AI_QUOTA_MONTHLY_JOBS: '2' })
    const { user, boardId } = await newUserWithBoard()
    // Two model jobs this month (recorded as the gateway would).
    for (let i = 0; i < 2; i++) await t.sql.query(`insert into ai_jobs (user_id, board_id, kind, status, created_at) values ($1, $2, 'generate_map', 'done', $3)`, [user, boardId, clock.toISOString()])
    // Last month's jobs don't count.
    await t.sql.query(`insert into ai_jobs (user_id, board_id, kind, status, created_at) values ($1, $2, 'generate_map', 'done', '2026-11-30T23:59:00Z')`, [user, boardId])
    expect(await monthlyUsage(t.sql, user, clock)).toMatchObject({ jobs: 2 })

    const expand = { kind: 'expand_node', boardId, baseVersion: 0, nodeId: 'n1', mode: 'children' }
    const over = await post(app, expand, user)
    expect(over.status).toBe(429)
    expect(await over.json()).toMatchObject({ code: 'quota_exceeded', retryable: false })

    // Markdown import calls no model: still allowed.
    expect((await post(app, importJob(boardId), user)).status).toBe(200)

    // Next month the allowance is back (the request then fails later, on the missing node, not on quota).
    clock = new Date('2027-01-01T00:00:01Z')
    expect((await post(app, expand, user)).status).not.toBe(429)
    clock = new Date('2026-12-20T10:00:00Z')

    // A user with their own key isn't limited by the platform allowance.
    await t.sql.query(`insert into provider_connections (user_id, provider, encrypted_key) values ($1, 'anthropic', 'v1:x:y:z')`, [user])
    expect((await post(app, expand, user)).status).not.toBe(429)
  })

  it('without limits configured, nobody is stopped', async () => {
    const { user, boardId } = await newUserWithBoard()
    for (let i = 0; i < 5; i++) await t.sql.query(`insert into ai_jobs (user_id, board_id, kind, status, created_at) values ($1, $2, 'chat', 'done', $3)`, [user, boardId, clock.toISOString()])
    expect((await post(appWith(), { kind: 'expand_node', boardId, baseVersion: 0, nodeId: 'n1', mode: 'children' }, user)).status).not.toBe(429)
  })

  it('answers 503 when the database or storage is not configured', async () => {
    const { user, boardId } = await newUserWithBoard()
    const app = createApp(loadConfig({ NODE_ENV: 'test' }), { verifyToken, sql: null, storage: null })
    const res = await post(app, importJob(boardId), user)
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ code: 'offline' })
  })
})
