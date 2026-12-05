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
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(), raw_user_meta_data jsonb default '{}'::jsonb);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
-- Supabase grants everything in public to its API roles by default. Migrations must undo this.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
-- Supabase Realtime: the table its channel authorization reads, and the topic of the join being checked.
create schema realtime;
create table realtime.messages (id bigserial primary key, topic text not null, extension text not null default 'broadcast', event text, payload jsonb, private boolean default true, inserted_at timestamptz default now());
alter table realtime.messages enable row level security;
create function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
grant usage on schema realtime to anon, authenticated, service_role;
grant select, insert on realtime.messages to anon, authenticated, service_role;
grant usage on sequence realtime.messages_id_seq to anon, authenticated, service_role;
grant execute on function realtime.topic() to anon, authenticated, service_role;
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
    await as(ALICE, `insert into invites (project_id, role, token_hash, created_by) values ($1, 'viewer', invite_token_hash('tok-link'), $2)`, [projectId, ALICE])
    // Knowing the stored hash is not enough: accept_invite hashes what it is given.
    expect(await fails(BOB, `select accept_invite(invite_token_hash('tok-link'))`)).toMatch(/invite_invalid/)
    const [{ accept_invite }] = await as<{ accept_invite: string }>(BOB, `select accept_invite('tok-link')`)
    expect(accept_invite).toBe(projectId)
    expect(await as(BOB, `select name from projects`)).toEqual([{ name: 'NLP' }])
    // Members can now see each other's profiles.
    expect(await as(BOB, `select id from profiles where id = $1`, [ALICE])).toHaveLength(1)
  })

  it('an email invite only works for that email, once', async () => {
    await as(ALICE, `insert into invites (project_id, email, role, token_hash, created_by) values ($1, 'carol@example.com', 'editor', invite_token_hash('tok-carol'), $2)`, [projectId, ALICE])
    expect(await fails(BOB, `select accept_invite('tok-carol')`)).toMatch(/invite_wrong_user/)
    await as(CAROL, `select accept_invite('tok-carol')`)
    expect(await as(CAROL, `select role from project_members where user_id = $1`, [CAROL])).toEqual([{ role: 'editor' }])
    expect(await fails(CAROL, `select accept_invite('tok-carol')`)).toMatch(/invite_invalid/)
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

describe('review fixes (#12)', () => {
  const EVE = '00000000-0000-0000-0000-0000000000ee'
  const FRANK = '00000000-0000-0000-0000-0000000000ff'

  it('viewers cannot write board content, directly or through append_op_batch', async () => {
    expect(await fails(BOB, ...append(CAROL, 1, batch('viewer-1')))).toMatch(/permission denied/)
    expect(await fails(BOB, `update boards set snapshot = '{"junk": true}'::jsonb where id = $1`, [boardId])).toMatch(/permission denied/)
    expect(await as(BOB, `update boards set name = 'x' where id = $1 returning id`, [boardId])).toEqual([])
  })

  it('board inserts cannot set version or snapshot', async () => {
    expect(await fails(CAROL, `insert into boards (project_id, name, version, snapshot) values ($1, 'x', 500, '{}')`, [projectId])).toMatch(/permission denied/)
    expect(await as(CAROL, `insert into boards (project_id, name) values ($1, 'ok') returning version`, [projectId])).toEqual([{ version: 0 }])
  })

  it('editing your profile email does not let you accept an invite for that email', async () => {
    await db.query(`insert into auth.users (id, email) values ($1, 'eve@example.com')`, [EVE])
    await as(ALICE, `insert into invites (project_id, email, role, token_hash, created_by) values ($1, 'zed@example.com', 'editor', invite_token_hash('tok-zed'), $2)`, [projectId, ALICE])
    expect(await fails(EVE, `update profiles set email = 'zed@example.com' where id = $1`, [EVE])).toMatch(/permission denied/)
    expect(await fails(EVE, `select accept_invite('tok-zed')`)).toMatch(/invite_wrong_user/)
    expect(await as(EVE, `update profiles set name = 'Eve' where id = $1 returning name`, [EVE])).toEqual([{ name: 'Eve' }])
  })

  it('projects cannot move into another workspace or a foreign folder', async () => {
    const aliceWs = await workspaceOf(ALICE)
    const carolWs = await workspaceOf(CAROL)
    const [{ id: carolFolder }] = await as<{ id: string }>(CAROL, `insert into folders (workspace_id, name) values ($1, 'Mine') returning id`, [carolWs])
    expect(await fails(CAROL, `update projects set workspace_id = $1 where id = $2`, [carolWs, projectId])).toMatch(/permission denied/)
    expect(await fails(CAROL, `update projects set folder_id = $1 where id = $2`, [carolFolder, projectId])).toMatch(/not in workspace/)
    const [{ id: aliceFolder }] = await as<{ id: string }>(ALICE, `insert into folders (workspace_id, name) values ($1, 'Courses') returning id`, [aliceWs])
    expect(await as(ALICE, `update projects set folder_id = $1 where id = $2 returning folder_id`, [aliceFolder, projectId])).toEqual([{ folder_id: aliceFolder }])
    expect(await fails(CAROL, `insert into folders (workspace_id, parent_id, name) values ($1, $2, 'x')`, [carolWs, aliceFolder])).toMatch(/not in workspace/)
  })

  it('the op log is append-only, even for the server, but goes away with its board', async () => {
    expect(await serverFails(`update op_batches set ops = '[]' where board_id = $1`, [boardId])).toMatch(/append-only/)
    expect(await serverFails(`delete from op_batches where board_id = $1`, [boardId])).toMatch(/append-only/)
    const [{ id: tmp }] = await as<{ id: string }>(CAROL, `insert into boards (project_id, name) values ($1, 'tmp') returning id`, [projectId])
    await asServer(`select append_op_batch($1, $2, 0, $3::jsonb, 'fp', '{}'::jsonb)`, [CAROL, tmp, batch('tmp-1')])
    await as(ALICE, `delete from boards where id = $1`, [tmp])
    expect(await asServer(`select count(*)::int as n from op_batches where board_id = $1`, [tmp])).toEqual([{ n: 0 }])
  })

  it('deleting a user keeps the projects, invites, and files they created', async () => {
    await db.query(`insert into auth.users (id, email) values ($1, 'frank@example.com')`, [FRANK])
    const ws = await workspaceOf(FRANK)
    const [{ id: p }] = await as<{ id: string }>(FRANK, `insert into projects (workspace_id, name, type, created_by) values ($1, 'Frank', 'study', $2) returning id`, [ws, FRANK])
    await db.query(`delete from auth.users where id = $1`, [FRANK])
    expect((await db.query(`select created_by from projects where id = $1`, [p])).rows).toEqual([{ created_by: null }])
  })

  it('only the server creates file rows: even an owner cannot insert one (review on #60)', async () => {
    const ws = await workspaceOf(ALICE)
    const [{ id: p }] = await as<{ id: string }>(ALICE, `insert into projects (workspace_id, name, type, created_by) values ($1, 'Files', 'study', $2) returning id`, [ws, ALICE])
    const forged = `insert into files (project_id, name, mime_type, size_bytes, storage_path, created_by) values ($1, 'x.pdf', 'application/pdf', 1, 'other-project/secret.pdf', $2)`
    expect(await fails(ALICE, forged, [p, ALICE])).toMatch(/permission denied/)
    await db.query(`insert into files (project_id, name, mime_type, size_bytes, storage_path, created_by) values ($1, 'ok.pdf', 'application/pdf', 1, 'p/ok.pdf', $2)`, [p, ALICE])
    expect(await as(ALICE, `select name from files where project_id = $1`, [p])).toEqual([{ name: 'ok.pdf' }]) // reading still works
  })

  it('only the server sets a project thumbnail: clients cannot point it at another file (review on #103)', async () => {
    const ws = await workspaceOf(ALICE)
    const [{ id: p }] = await as<{ id: string }>(ALICE, `insert into projects (workspace_id, name, type, created_by) values ($1, 'Thumbs', 'study', $2) returning id`, [ws, ALICE])
    expect(await fails(ALICE, `update projects set thumbnail_path = 'other-project/secret.pdf' where id = $1`, [p])).toMatch(/permission denied/)
    expect(await fails(null, `update projects set thumbnail_path = 'other-project/secret.pdf' where id = $1`, [p])).toMatch(/permission denied/)
    await as(ALICE, `update projects set name = 'Renamed' where id = $1`, [p]) // other details stay editable
    await asServer(`update projects set thumbnail_path = $2 where id = $1`, [p, `thumbnails/${p}/b-v1.svg`])
    expect(await as(ALICE, `select name, thumbnail_path from projects where id = $1`, [p])).toEqual([{ name: 'Renamed', thumbnail_path: `thumbnails/${p}/b-v1.svg` }])
  })

  it('tables added by later migrations start closed to clients', async () => {
    await db.exec(`create table public.later_table (id int); insert into public.later_table values (1);`)
    expect(await fails(ALICE, `select * from later_table`)).toMatch(/permission denied/)
    expect(await fails(null, `select * from later_table`)).toMatch(/permission denied/)
  })
})

describe('review commitments (#24, #28)', () => {
  const GUS = '00000000-0000-0000-0000-000000000099'
  const HAL = '00000000-0000-0000-0000-000000000098'

  it('only owners archive, trash, or restore a project; editors still edit details', async () => {
    expect(await fails(CAROL, `update projects set archived_at = now() where id = $1`, [projectId])).toMatch(/only the owner/)
    expect(await fails(CAROL, `update projects set trashed_at = now() where id = $1`, [projectId])).toMatch(/only the owner/)
    expect(await as(CAROL, `update projects set name = 'NLP 2' where id = $1 returning name`, [projectId])).toEqual([{ name: 'NLP 2' }])
    await as(ALICE, `update projects set archived_at = now() where id = $1`, [projectId])
    await as(ALICE, `update projects set archived_at = null where id = $1`, [projectId])
    expect(await as(ALICE, `select archived_at from projects where id = $1`, [projectId])).toEqual([{ archived_at: null }])
  })

  it('members can leave; owners cannot remove themselves; nobody removes others without owning', async () => {
    await as(ALICE, `insert into invites (project_id, role, token_hash, created_by) values ($1, 'viewer', invite_token_hash('tok-leave'), $2)`, [projectId, ALICE])
    await db.query(`insert into auth.users (id, email) values ($1, 'gus@example.com')`, [GUS])
    await as(GUS, `select accept_invite('tok-leave')`)
    expect(await as(GUS, `delete from project_members where project_id = $1 and user_id = $2 returning user_id`, [projectId, CAROL])).toEqual([])
    expect(await as(GUS, `delete from project_members where project_id = $1 and user_id = $2 returning user_id`, [projectId, GUS])).toEqual([{ user_id: GUS }])
    expect(await as(GUS, `select id from projects where id = $1`, [projectId])).toEqual([])
    expect(await as(ALICE, `delete from project_members where project_id = $1 and user_id = $2 returning user_id`, [projectId, ALICE])).toEqual([])
  })

  it('pending email invites are claimed on sign-in, only with a verified email', async () => {
    await as(ALICE, `insert into invites (project_id, email, role, token_hash, created_by) values ($1, 'Hal@Example.com', 'editor', invite_token_hash('tok-hal'), $2)`, [projectId, ALICE])
    await db.query(`insert into auth.users (id, email, email_confirmed_at) values ($1, 'hal@example.com', null)`, [HAL])
    expect(await as(HAL, `select claim_email_invites() as p`)).toEqual([])
    await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [HAL])
    expect(await as(HAL, `select claim_email_invites() as p`)).toEqual([{ p: projectId }])
    expect(await as(HAL, `select role from project_members where project_id = $1 and user_id = $2`, [projectId, HAL])).toEqual([{ role: 'editor' }])
    // Claimed once: the invite is used, and the link no longer works.
    expect(await as(HAL, `select claim_email_invites() as p`)).toEqual([])
    expect(await fails(HAL, `select accept_invite('tok-hal')`)).toMatch(/invite_invalid/)
    expect(await fails(null, `select claim_email_invites()`)).toMatch(/permission denied/)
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

describe('the live board channel (U25)', () => {
  const STRANGER = '00000000-0000-0000-0000-0000000000ff'

  /** Act as `userId` joining or sending on Realtime topic `topic`, like Realtime's authorization check. */
  async function onTopic<T = Record<string, unknown>>(userId: string | null, topic: string, sql: string, params: readonly unknown[] = []): Promise<T[]> {
    await db.query(`select set_config('realtime.topic', $1, false)`, [topic])
    try {
      return await as<T>(userId, sql, params)
    } finally {
      await db.query(`select set_config('realtime.topic', '', false)`)
    }
  }

  it('lets project members join and send on their board channel, and nobody else', async () => {
    await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'stranger@example.com', '{"name": "x"}') on conflict do nothing`, [STRANGER])
    const topic = `board:${boardId}`
    await db.query(`insert into realtime.messages (topic, event, payload) values ($1, 'ops', '{}')`, [topic])
    const read = `select count(*)::int as n from realtime.messages where topic = realtime.topic()`
    const send = `insert into realtime.messages (topic, event, payload) values (realtime.topic(), 'cursor', '{}') returning id`

    expect(await onTopic(ALICE, topic, read)).toEqual([{ n: 1 }]) // owner
    expect(await onTopic(BOB, topic, read)).toEqual([{ n: 1 }]) // viewer: may watch live too
    expect(await onTopic(BOB, topic, send)).toHaveLength(1) // and send a cursor
    expect(await onTopic(STRANGER, topic, read)).toEqual([{ n: 0 }])
    expect(await failsOn(STRANGER, topic, send)).toMatch(/row-level security/)
    expect(await failsOn(null, topic, send)).toMatch(/row-level security|permission denied/)
    // Malformed or other topics are refused, even for a member.
    expect(await onTopic(ALICE, `board:${boardId}x`, read)).toEqual([{ n: 0 }])
    expect(await onTopic(ALICE, 'board:not-a-uuid', read)).toEqual([{ n: 0 }])
  })

  async function failsOn(userId: string | null, topic: string, sql: string): Promise<string> {
    try {
      await onTopic(userId, topic, sql)
    } catch (e) {
      return (e as Error).message
    }
    throw new Error(`expected failure: ${sql}`)
  }
})

describe('profile fields (U17)', () => {
  it('lets you edit your own presentation fields, but never your email or anyone else', async () => {
    expect(await as(ALICE, `update profiles set nickname = 'al', role = 'student', institution = 'BINUS' where id = $1 returning nickname`, [ALICE])).toEqual([{ nickname: 'al' }])
    expect(await fails(ALICE, `update profiles set email = 'evil@example.com' where id = $1`, [ALICE])).toMatch(/permission denied/)
    expect(await as(ALICE, `update profiles set nickname = 'x' where id = $1 returning id`, [BOB])).toEqual([])
    expect(await fails(ALICE, `update profiles set role = 'king' where id = $1`, [ALICE])).toMatch(/check constraint/)
  })
})
