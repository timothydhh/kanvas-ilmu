import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'

/**
 * Runs supabase/migrations against PGlite (Postgres in WASM) with a minimal
 * stand-in for Supabase's auth schema and roles, then checks row-level
 * security by acting as different users. No Docker or Supabase account needed.
 */

const MIGRATIONS = join(import.meta.dirname, '../../../supabase/migrations')

/** Just enough of Supabase's platform for the migrations to run. */
const SUPABASE_STUB = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
`

const ALICE = '00000000-0000-0000-0000-00000000000a'
const BOB = '00000000-0000-0000-0000-00000000000b'
const CAROL = '00000000-0000-0000-0000-00000000000c'

let db: PGlite

/** Run `sql` as the server (service_role), which bypasses RLS like Supabase's service key. */
async function asServer<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
  await db.exec(`set role service_role;`)
  try {
    return (await db.query<T>(sql, [...params])).rows
  } finally {
    await db.exec(`reset role;`)
  }
}

async function serverFails(sql: string, params: readonly unknown[] = []): Promise<string> {
  try {
    await asServer(sql, params)
  } catch (e) {
    return (e as Error).message
  }
  throw new Error(`expected failure: ${sql}`)
}

const append = (userId: string, expected: number, batchJson: string, snapshot = '{"clusters":[],"nodes":[],"edges":[]}') =>
  [`select append_op_batch($1, $2, $3, $4::jsonb, 'fp-' || ($4::jsonb ->> 'batchId'), $5::jsonb) as v`, [userId, boardId, expected, batchJson, snapshot]] as const

/** Run `sql` as a signed-in user (or anon when userId is null), then return to superuser. */
async function as<T = Record<string, unknown>>(userId: string | null, sql: string, params: readonly unknown[] = []): Promise<T[]> {
  await db.exec(userId ? `set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false);` : `set role anon; select set_config('request.jwt.claim.sub', '', false);`)
  try {
    return (await db.query<T>(sql, [...params])).rows
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`)
  }
}

async function fails(userId: string | null, sql: string, params: readonly unknown[] = []): Promise<string> {
  try {
    await as(userId, sql, params)
  } catch (e) {
    return (e as Error).message
  }
  throw new Error(`expected failure: ${sql}`)
}

const workspaceOf = async (userId: string) =>
  (await as<{ id: string }>(userId, `select id from workspaces where created_by = $1`, [userId]))[0].id

const batch = (batchId: string, authorId = 'spoofed') =>
  JSON.stringify({ batchId, schemaVersion: 1, author: { type: 'user', id: authorId }, ops: [{ op: 'delete_node', id: 'x' }] })

let projectId: string
let boardId: string

beforeAll(async () => {
  db = new PGlite()
  await db.exec(SUPABASE_STUB)
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'))
  }
  for (const [id, email] of [
    [ALICE, 'alice@example.com'],
    [BOB, 'bob@example.com'],
    [CAROL, 'carol@example.com'],
  ]) {
    await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{"name": "x"}')`, [id, email])
  }
})

describe('sign-up', () => {
  it('creates a profile and a personal workspace the user owns', async () => {
    const [p] = await as<{ email: string }>(ALICE, `select email from profiles where id = $1`, [ALICE])
    expect(p.email).toBe('alice@example.com')
    const members = await as<{ role: string }>(ALICE, `select role from workspace_members where user_id = $1`, [ALICE])
    expect(members).toEqual([{ role: 'owner' }])
  })

  it("doesn't expose other users' profiles or workspaces", async () => {
    expect(await as(ALICE, `select id from profiles where id = $1`, [BOB])).toEqual([])
    expect(await as(ALICE, `select id from workspaces where created_by = $1`, [BOB])).toEqual([])
  })
})

describe('projects and sharing', () => {
  it('the creator of a project becomes its owner', async () => {
    const ws = await workspaceOf(ALICE)
    ;[{ id: projectId }] = await as<{ id: string }>(ALICE, `insert into projects (workspace_id, name, type, created_by) values ($1, 'NLP', 'study', $2) returning id`, [ws, ALICE])
    expect(await as(ALICE, `select role from project_members where project_id = $1`, [projectId])).toEqual([{ role: 'owner' }])
    ;[{ id: boardId }] = await as<{ id: string }>(ALICE, `insert into boards (project_id, name) values ($1, 'Main') returning id`, [projectId])
  })

  it('non-members see nothing', async () => {
    expect(await as(BOB, `select id from projects`)).toEqual([])
    expect(await as(BOB, `select id from boards`)).toEqual([])
  })

  it("can't create a project in someone else's workspace", async () => {
    const ws = await workspaceOf(ALICE)
    expect(await fails(BOB, `insert into projects (workspace_id, name, type, created_by) values ($1, 'x', 'study', $2)`, [ws, BOB])).toMatch(/row-level security/)
  })

  it("non-owners can't add themselves as members", async () => {
    expect(await fails(BOB, `insert into project_members (project_id, user_id, role) values ($1, $2, 'owner')`, [projectId, BOB])).toMatch(/row-level security/)
  })

  it('a link invite grants its role', async () => {
    await as(ALICE, `insert into invites (project_id, role, token_hash, created_by) values ($1, 'viewer', 'hash-link', $2)`, [projectId, ALICE])
    const [{ accept_invite }] = await as<{ accept_invite: string }>(BOB, `select accept_invite('hash-link')`)
    expect(accept_invite).toBe(projectId)
    expect(await as(BOB, `select name from projects`)).toEqual([{ name: 'NLP' }])
    // Members can now see each other's profiles.
    expect(await as(BOB, `select id from profiles where id = $1`, [ALICE])).toHaveLength(1)
  })

  it('an email invite only works for that email, once', async () => {
    await as(ALICE, `insert into invites (project_id, email, role, token_hash, created_by) values ($1, 'carol@example.com', 'editor', 'hash-carol', $2)`, [projectId, ALICE])
    expect(await fails(BOB, `select accept_invite('hash-carol')`)).toMatch(/invite_wrong_user/)
    await as(CAROL, `select accept_invite('hash-carol')`)
    expect(await as(CAROL, `select role from project_members where user_id = $1`, [CAROL])).toEqual([{ role: 'editor' }])
    expect(await fails(CAROL, `select accept_invite('hash-carol')`)).toMatch(/invite_invalid/)
  })

  it("viewers can't edit the project or create boards", async () => {
    expect(await as(BOB, `update projects set name = 'hacked' where id = $1 returning id`, [projectId])).toEqual([])
    expect(await fails(BOB, `insert into boards (project_id, name) values ($1, 'x')`, [projectId])).toMatch(/row-level security/)
  })
})

describe('board content', () => {
  it('the server appends op batches for editors; the version bumps and the log records the user', async () => {
    const [{ v }] = await asServer<{ v: number }>(...append(CAROL, 0, batch('b1')))
    expect(v).toBe(1)
    const log = await as(BOB, `select version, author_type, author_id, fingerprint from op_batches where board_id = $1`, [boardId])
    expect(log).toEqual([{ version: 1, author_type: 'user', author_id: CAROL, fingerprint: 'fp-b1' }])
  })

  it('a stale expected version is a version_conflict', async () => {
    expect(await serverFails(...append(CAROL, 0, batch('b2')))).toMatch(/version_conflict/)
  })

  it('a duplicate batch id is rejected and the version does not move', async () => {
    expect(await serverFails(...append(CAROL, 1, batch('b1')))).toMatch(/duplicate key/)
    expect(await as(CAROL, `select version from boards where id = $1`, [boardId])).toEqual([{ version: 1 }])
  })

  it('the server cannot append on behalf of viewers or outsiders', async () => {
    expect(await serverFails(...append(BOB, 1, batch('b3')))).toMatch(/forbidden/)
    await db.query(`insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000dd', 'dave@example.com')`)
    expect(await serverFails(...append('00000000-0000-0000-0000-0000000000dd', 1, batch('b4')))).toMatch(/forbidden/)
  })

  it('browsers cannot call append_op_batch directly, even as an editor', async () => {
    expect(await fails(CAROL, ...append(CAROL, 1, batch('b5')))).toMatch(/permission denied/)
  })

  it('content can only change through append_op_batch', async () => {
    expect(await fails(CAROL, `update boards set snapshot = '{}'::jsonb where id = $1`, [boardId])).toMatch(/permission denied/)
    expect(await fails(CAROL, `update boards set version = 99 where id = $1`, [boardId])).toMatch(/permission denied/)
    expect(await fails(CAROL, `insert into op_batches (board_id, batch_id, version, author_type, author_id, schema_version, ops, fingerprint) values ($1, 'x', 9, 'user', 'x', 1, '[]', 'x')`, [boardId])).toMatch(/permission denied/)
    expect(await as(CAROL, `update boards set name = 'Renamed' where id = $1 returning name`, [boardId])).toEqual([{ name: 'Renamed' }])
  })

  it("users can't look up other users' roles", async () => {
    expect(await fails(BOB, `select project_role_of($1, $2)`, [projectId, CAROL])).toMatch(/permission denied/)
  })
})

describe('private and server-only data', () => {
  it('mastery is visible only to its owner', async () => {
    await as(BOB, `insert into user_node_progress (user_id, board_id, node_id, status) values ($1, $2, 'n1', 'mastered')`, [BOB, boardId])
    expect(await as(BOB, `select status from user_node_progress`)).toEqual([{ status: 'mastered' }])
    expect(await as(ALICE, `select status from user_node_progress`)).toEqual([])
    expect(await fails(ALICE, `insert into user_node_progress (user_id, board_id, node_id, status) values ($1, $2, 'n1', 'new')`, [BOB, boardId])).toMatch(/row-level security/)
  })

  it("you can't track progress on a board you can't see", async () => {
    expect(await fails('00000000-0000-0000-0000-0000000000dd', `insert into user_node_progress (user_id, board_id, node_id, status) values ($1, $2, 'n1', 'new')`, ['00000000-0000-0000-0000-0000000000dd', boardId])).toMatch(/row-level security/)
  })

  it('API keys and AI job writes are server-only', async () => {
    expect(await fails(ALICE, `select * from provider_connections`)).toMatch(/permission denied/)
    expect(await fails(ALICE, `insert into ai_jobs (user_id, kind) values ($1, 'generate_map')`, [ALICE])).toMatch(/permission denied/)
  })

  it('anonymous users get nothing', async () => {
    expect(await fails(null, `select * from projects`)).toMatch(/permission denied/)
    expect(await fails(null, ...append(ALICE, 1, batch('anon')))).toMatch(/permission denied/)
  })
})
