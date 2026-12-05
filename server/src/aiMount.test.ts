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
import { encryptProviderKey, parseSecret } from './keys/crypto'
import { jobProvider, monthlyUsage } from './quota/quota'
import { createModelRouter, DEFAULT_MODEL, JOB_KINDS, PROVIDERS, type AdapterFactory, type GatewayConfig } from './ai/gateway'
import { MemoryAiPorts } from './ai/memoryPorts'
import type { AiJobRequest } from '../../src/shared/ai'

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

  })

  it('demo trial: accounts made after the cut-off get one AI run in total; older accounts keep the normal allowance', async () => {
    const app = appWith({ AI_QUOTA_MONTHLY_JOBS: '30', AI_TRIAL_USERS_SINCE: '2026-12-05T18:52:00Z', AI_TRIAL_JOBS: '1' })
    const expand = (boardId: string) => ({ kind: 'expand_node', boardId, baseVersion: 0, nodeId: 'n1', mode: 'children' })
    const job = (user: string, boardId: string, status = 'done', tokens = 0, at = '2026-11-01T00:00:00Z') =>
      t.sql.query(`insert into ai_jobs (user_id, board_id, kind, status, tokens_in, created_at) values ($1, $2, 'generate_map', $3, $4, $5)`, [user, boardId, status, tokens, at])

    const trial = await newUserWithBoard() // created now, after the cut-off
    expect((await post(app, expand(trial.boardId), trial.user)).status).not.toBe(429)
    // A failed run that never reached the model doesn't use up the trial.
    await job(trial.user, trial.boardId, 'error')
    expect((await post(app, expand(trial.boardId), trial.user)).status).not.toBe(429)
    // One counted run, even last month, and the trial is over for good.
    await job(trial.user, trial.boardId)
    const over = await post(app, expand(trial.boardId), trial.user)
    expect(over.status).toBe(429)
    expect(await over.json()).toMatchObject({ code: 'quota_exceeded', retryable: false })
    // Markdown import calls no model: still allowed.
    expect((await post(app, importJob(trial.boardId), trial.user)).status).toBe(200)

    const old = await newUserWithBoard()
    await t.sql.query(`update auth.users set created_at = '2026-12-01T00:00:00Z' where id = $1`, [old.user])
    await job(old.user, old.boardId, 'done', 10, clock.toISOString())
    await job(old.user, old.boardId, 'done', 10, clock.toISOString())
    expect((await post(app, expand(old.boardId), old.user)).status).not.toBe(429)
  })

  it('without AI_TRIAL_USERS_SINCE there is no trial limit', async () => {
    const app = appWith({ AI_QUOTA_MONTHLY_JOBS: '30' })
    const u = await newUserWithBoard()
    await t.sql.query(`insert into ai_jobs (user_id, board_id, kind, status, created_at) values ($1, $2, 'generate_map', 'done', $3)`, [u.user, u.boardId, clock.toISOString()])
    expect((await post(app, { kind: 'expand_node', boardId: u.boardId, baseVersion: 0, nodeId: 'n1', mode: 'children' }, u.user)).status).not.toBe(429)
  })

  describe('BYOK skips the quota only when the job runs on a usable own key', () => {
    const SECRET = Buffer.alloc(32, 7).toString('base64')
    const OTHER_SECRET = Buffer.alloc(32, 9).toString('base64')
    // The default router (not a fixed adapter), with a fake Anthropic adapter and a platform key.
    const routerApp = (env: Record<string, string>) =>
      createApp(loadConfig({ NODE_ENV: 'test', AI_QUOTA_MONTHLY_JOBS: '1', ...env }), {
        verifyToken,
        sql: t.sql,
        storage: memoryStorage(),
        aiGateway: { default: { provider: 'anthropic', model: 'claude-test' }, byKind: {}, platformKeys: { anthropic: 'platform' }, effort: 'low' },
        aiAdapters: { anthropic: () => new FakeModelAdapter() },
        now: () => clock,
      })
    async function overLimitUser() {
      const u = await newUserWithBoard()
      await t.sql.query(`insert into ai_jobs (user_id, board_id, kind, status, created_at) values ($1, $2, 'generate_map', 'done', $3)`, [u.user, u.boardId, clock.toISOString()])
      return { ...u, expand: { kind: 'expand_node', boardId: u.boardId, baseVersion: 0, nodeId: 'n1', mode: 'children' } }
    }
    const saveKey = (user: string, provider: string, secret: string) =>
      t.sql.query(`insert into provider_connections (user_id, provider, encrypted_key) values ($1, $2, $3)`, [user, provider, encryptProviderKey(parseSecret(secret), user, provider, 'sk-user')])

    it('exempts a user whose key matches the provider the router picks', async () => {
      const { user, expand } = await overLimitUser()
      await saveKey(user, 'anthropic', SECRET)
      expect((await post(routerApp({ PROVIDER_KEY_SECRET: SECRET }), expand, user)).status).not.toBe(429)
    })

    it('still limits a user whose only key is for another provider', async () => {
      const { user, expand } = await overLimitUser()
      await saveKey(user, 'openai', SECRET)
      expect((await post(routerApp({ PROVIDER_KEY_SECRET: SECRET }), expand, user)).status).toBe(429)
    })

    it('still limits when PROVIDER_KEY_SECRET is unset (the router would use the platform key)', async () => {
      const { user, expand } = await overLimitUser()
      await saveKey(user, 'anthropic', SECRET)
      expect((await post(routerApp({}), expand, user)).status).toBe(429)
    })

    it("still limits when the saved key doesn't decrypt", async () => {
      const { user, expand } = await overLimitUser()
      await saveKey(user, 'anthropic', OTHER_SECRET)
      const errors = console.error
      console.error = () => {}
      try {
        expect((await post(routerApp({ PROVIDER_KEY_SECRET: SECRET }), expand, user)).status).toBe(429)
      } finally {
        console.error = errors
      }
    })

    it('exempts chat window messages on the default provider when the user has that key (#204)', async () => {
      const { user, boardId } = await overLimitUser()
      const assistant = (app: ReturnType<typeof routerApp>) => app.request('/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user}` },
        body: JSON.stringify({ boardId, baseVersion: 0, message: 'make me a map' }),
      })
      expect((await assistant(routerApp({ PROVIDER_KEY_SECRET: SECRET }))).status).toBe(429)
      await saveKey(user, 'anthropic', SECRET)
      expect((await assistant(routerApp({ PROVIDER_KEY_SECRET: SECRET }))).status).not.toBe(429)
    })

    it("follows the request's own model choice", async () => {
      const { user, boardId } = await overLimitUser()
      await saveKey(user, 'openai', SECRET)
      // Runs on the user's OpenAI key, so no quota (the request then fails validation on its mode, with 400).
      const res = await post(routerApp({ PROVIDER_KEY_SECRET: SECRET }), { kind: 'expand_node', boardId, baseVersion: 0, nodeId: 'n1', mode: 'children', model: { provider: 'openai', model: 'gpt-x' } }, user)
      expect(res.status).not.toBe(429)
    })
  })

  it("doesn't count jobs that were cancelled or failed before the model did any work (#203)", async () => {
    const { user, boardId } = await newUserWithBoard()
    const job = (status: string, tokens: number | null = null) =>
      t.sql.query(`insert into ai_jobs (user_id, board_id, kind, status, tokens_in, created_at) values ($1, $2, 'chat', $3, $4, $5)`, [user, boardId, status, tokens, clock.toISOString()])
    for (let i = 0; i < 28; i++) await job('cancelled')
    await job('done')
    await job('error')
    expect(await monthlyUsage(t.sql, user, clock)).toMatchObject({ jobs: 1 })
    const app = appWith({ AI_QUOTA_MONTHLY_JOBS: '30' })
    const send = () => app.request('/ai/assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user}` },
      body: JSON.stringify({ boardId, baseVersion: 0, message: 'what next?' }),
    })
    expect((await send()).status).not.toBe(429)
    // A failed or stopped job that spent tokens still counts, so an error isn't free work.
    await job('error', 500)
    await job('cancelled', 200)
    expect(await monthlyUsage(t.sql, user, clock)).toMatchObject({ jobs: 3 })
  })

  it('meters chat window messages like job starts (U11 route), before the route runs', async () => {
    const app = appWith({ AI_QUOTA_MONTHLY_JOBS: '0' })
    const { user, boardId } = await newUserWithBoard()
    const res = await app.request('/ai/assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user}` },
      body: JSON.stringify({ boardId, baseVersion: 0, message: 'make me a map' }),
    })
    expect(res.status).toBe(429)
  })

  it('only job starts are checked: other POSTs under /ai never answer 429', async () => {
    const app = appWith({ AI_QUOTA_MONTHLY_JOBS: '0' })
    const { user } = await newUserWithBoard()
    const res = await app.request(`/ai/jobs/${randomUUID()}/outcome`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user}` },
      body: JSON.stringify({ accepted: true }),
    })
    expect(res.status).not.toBe(429)
  })

  it('an over-limit message does not point to a settings screen that does not exist yet', async () => {
    const { user, boardId } = await newUserWithBoard()
    const res = await post(appWith({ AI_QUOTA_MONTHLY_JOBS: '0' }), { kind: 'expand_node', boardId, baseVersion: 0, nodeId: 'n1', mode: 'children' }, user)
    expect(res.status).toBe(429)
    expect(((await res.json()) as { message: string }).message).not.toMatch(/settings/)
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

describe('jobProvider (mirrors the gateway router)', () => {
  const config = { default: DEFAULT_MODEL, byKind: { expand_node: { provider: 'openai' as const, model: 'm' } }, platformKeys: {}, effort: 'low' as const }
  it('uses the request model, else the per-kind model, else the default; none for Markdown import', () => {
    expect(jobProvider(config, { kind: 'chat', model: { provider: 'gemini', model: 'g' } })).toBe('gemini')
    expect(jobProvider(config, { kind: 'expand_node' })).toBe('openai')
    expect(jobProvider(config, { kind: 'generate_map' })).toBe(DEFAULT_MODEL.provider)
    expect(jobProvider(config, { kind: 'import_markdown' })).toBeNull()
  })

  it('agrees with the router on every kind, with and without a picked model', async () => {
    const full: GatewayConfig = { ...config, byKind: { ...config.byKind, chat: { provider: 'gemini', model: 'g' } }, platformKeys: Object.fromEntries(PROVIDERS.map((p) => [p, 'k'])) }
    let built: string | null = null
    const adapters = Object.fromEntries(PROVIDERS.map((p): [string, AdapterFactory] => [p, ({ model }) => ((built = p), new FakeModelAdapter({ model }))]))
    const router = createModelRouter({ config: full, keys: new MemoryAiPorts().keys, adapters })
    for (const kind of JOB_KINDS) {
      for (const model of [undefined, { provider: 'gemini' as const, model: 'g' }]) {
        built = null
        // The router reads only the kind and the model, so the rest of the request can be left out here.
        await router.forJob({ id: 'u1' }, { kind, model } as AiJobRequest)
        expect([kind, model?.provider, jobProvider(full, { kind, model })]).toEqual([kind, model?.provider, built])
      }
    }
  })

  it('finds no provider in a body without a known kind', () => {
    for (const body of [undefined, null, 'x', {}, { kind: 'summarize' }]) expect(jobProvider(config, body)).toBeNull()
  })
})

describe('quota config', () => {
  it('reads an empty AI_QUOTA_* variable as unset, not 0', () => {
    const c = loadConfig({ NODE_ENV: 'test', AI_QUOTA_MONTHLY_JOBS: '', AI_QUOTA_MONTHLY_COST_USD: ' ' })
    expect(c.AI_QUOTA_MONTHLY_JOBS).toBeUndefined()
    expect(c.AI_QUOTA_MONTHLY_COST_USD).toBeUndefined()
    expect(loadConfig({ NODE_ENV: 'test', AI_QUOTA_MONTHLY_JOBS: '0' }).AI_QUOTA_MONTHLY_JOBS).toBe(0)
  })
})
