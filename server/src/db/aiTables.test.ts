import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './testDb'

/** B1.5: conversations, messages, outline cache. Run as different users with Supabase's default grants (see testDb). */

const ANA = '00000000-0000-0000-0000-0000000000a1'
const BO = '00000000-0000-0000-0000-0000000000b1'
const CY = '00000000-0000-0000-0000-0000000000c1'

let t: TestDb
let projectId: string
let boardId: string

async function as<T = Record<string, unknown>>(userId: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
  await t.db.exec(userId ? `set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false);` : `set role anon;`)
  try {
    return (await t.db.query<T>(sql, params)).rows
  } finally {
    await t.db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`)
  }
}
async function fails(userId: string | null, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await as(userId, sql, params)
  } catch (e) {
    return (e as Error).message
  }
  throw new Error(`expected failure: ${sql}`)
}

beforeAll(async () => {
  t = await createTestDb()
  for (const [id, email] of [[ANA, 'ana@x.co'], [BO, 'bo@x.co'], [CY, 'cy@x.co']]) await t.addUser(id, email)
  const ws = (await t.sql.query<{ id: string }>(`select id from workspaces where created_by = $1`, [ANA])).rows[0].id
  projectId = (await t.sql.query<{ id: string }>(`insert into projects (workspace_id, name, type, created_by) values ($1, 'NLP', 'study', $2) returning id`, [ws, ANA])).rows[0].id
  boardId = (await t.sql.query<{ id: string }>(`insert into boards (project_id, name) values ($1, 'Main') returning id`, [projectId])).rows[0].id
  await t.sql.query(`insert into project_members (project_id, user_id, role) values ($1, $2, 'viewer')`, [projectId, BO])
})

describe('conversations and messages', () => {
  it('a member starts a private conversation; others in the project cannot see it', async () => {
    const [{ id }] = await as<{ id: string }>(BO, `insert into conversations (user_id, project_id, board_id, title) values ($1, $2, $3, 'Study NLP') returning id`, [BO, projectId, boardId])
    // The Friend engine (server) writes messages.
    await t.sql.query(`insert into messages (conversation_id, role, text) values ($1, 'user', 'where do I start?'), ($1, 'friend', 'Tokenization first.')`, [id])
    expect(await as(BO, `select role, text from messages where conversation_id = $1 order by created_at, role desc`, [id])).toEqual([
      { role: 'user', text: 'where do I start?' },
      { role: 'friend', text: 'Tokenization first.' },
    ])
    expect(await as(ANA, `select id from conversations`)).toEqual([])
    expect(await as(ANA, `select id from messages where conversation_id = $1`, [id])).toEqual([])
  })

  it('you cannot start a conversation in a project you are not in, or as someone else', async () => {
    expect(await fails(CY, `insert into conversations (user_id, project_id) values ($1, $2)`, [CY, projectId])).toMatch(/row-level security/)
    expect(await fails(BO, `insert into conversations (user_id, project_id) values ($1, $2)`, [ANA, projectId])).toMatch(/row-level security/)
  })

  it('clients cannot write messages or summaries; the server can', async () => {
    const [{ id }] = await as<{ id: string }>(BO, `insert into conversations (user_id, project_id) values ($1, $2) returning id`, [BO, projectId])
    expect(await fails(BO, `insert into messages (conversation_id, role, text) values ($1, 'friend', 'spoofed')`, [id])).toMatch(/permission denied/)
    expect(await fails(BO, `update conversations set summary = 'x' where id = $1`, [id])).toMatch(/permission denied/)
    expect(await as(BO, `update conversations set title = 'Renamed' where id = $1 returning title`, [id])).toEqual([{ title: 'Renamed' }])
    await t.sql.query(`update conversations set summary = 'goal: NLP exam' where id = $1`, [id])
    expect(await as(BO, `select summary from conversations where id = $1`, [id])).toEqual([{ summary: 'goal: NLP exam' }])
  })

  it('a new message bumps the conversation; deleting the board keeps the chat; leaving cascades nothing silently', async () => {
    const [{ id, updated_at: before }] = await as<{ id: string; updated_at: string }>(BO, `insert into conversations (user_id, project_id, board_id) values ($1, $2, $3) returning id, updated_at`, [BO, projectId, boardId])
    await new Promise((r) => setTimeout(r, 5))
    await t.sql.query(`insert into messages (conversation_id, role, text) values ($1, 'user', 'hi')`, [id])
    const [{ updated_at: after }] = await as<{ updated_at: string }>(BO, `select updated_at from conversations where id = $1`, [id])
    expect(new Date(after).getTime()).toBeGreaterThan(new Date(before).getTime())

    const [{ id: tmpBoard }] = (await t.sql.query<{ id: string }>(`insert into boards (project_id, name) values ($1, 'Tmp') returning id`, [projectId])).rows
    await t.sql.query(`update conversations set board_id = $2 where id = $1`, [id, tmpBoard])
    await t.sql.query(`delete from boards where id = $1`, [tmpBoard])
    expect(await as(BO, `select board_id from conversations where id = $1`, [id])).toEqual([{ board_id: null }])
  })

  it('anonymous users get nothing', async () => {
    expect(await fails(null, `select * from conversations`)).toMatch(/permission denied/)
    expect(await fails(null, `select * from messages`)).toMatch(/permission denied/)
  })
})

describe('ai_outline_cache', () => {
  it('is server-only and keyed by file hash + prompt version + model', async () => {
    await t.sql.query(`insert into ai_outline_cache (file_hash, prompt_version, model, outline) values ($1, 'v1', 'm', '{"clusters":[]}')`, ['a'.repeat(64)])
    await expect(t.sql.query(`insert into ai_outline_cache (file_hash, prompt_version, model, outline) values ($1, 'v1', 'm', '{}')`, ['a'.repeat(64)])).rejects.toThrow(/duplicate key/)
    expect(await fails(ANA, `select * from ai_outline_cache`)).toMatch(/permission denied/)
  })
})
