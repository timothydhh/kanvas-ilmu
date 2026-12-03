import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './testDb'

/** #94: file_extractions + file_chunks. Run as different users with Supabase's default grants (see testDb). */

const ANA = '00000000-0000-0000-0000-0000000000a1'
const BO = '00000000-0000-0000-0000-0000000000b1'
const CY = '00000000-0000-0000-0000-0000000000c1'

let t: TestDb
let projectId: string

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

async function addFile(): Promise<string> {
  const { rows } = await t.sql.query<{ id: string }>(
    `insert into files (project_id, name, mime_type, size_bytes, status, storage_path, created_by)
     values ($1, 'notes.pdf', 'application/pdf', 4, 'ready', 'x', $2) returning id`,
    [projectId, ANA],
  )
  return rows[0].id
}
const replace = (fileId: string, version: string, chunks: unknown) =>
  t.sql.query(`select public.replace_file_chunks($1, $2, $3::jsonb)`, [fileId, version, JSON.stringify(chunks)])
const stored = async (fileId: string) =>
  (await t.sql.query<{ chunk_index: number; text: string }>(`select chunk_index, text from file_chunks where file_id = $1 order by chunk_index`, [fileId])).rows
const version = async (fileId: string) =>
  (await t.sql.query<{ extractor_version: string }>(`select extractor_version from file_extractions where file_id = $1`, [fileId])).rows

beforeAll(async () => {
  t = await createTestDb()
  for (const [id, email] of [[ANA, 'ana@x.co'], [BO, 'bo@x.co'], [CY, 'cy@x.co']]) await t.addUser(id, email)
  const ws = (await t.sql.query<{ id: string }>(`select id from workspaces where created_by = $1`, [ANA])).rows[0].id
  projectId = (await t.sql.query<{ id: string }>(`insert into projects (workspace_id, name, type, created_by) values ($1, 'NLP', 'study', $2) returning id`, [ws, ANA])).rows[0].id
  await t.sql.query(`insert into project_members (project_id, user_id, role) values ($1, $2, 'viewer')`, [projectId, BO])
})

describe('file chunks', () => {
  it("replace_file_chunks swaps all of a file's chunks in one step, or none of them", async () => {
    const f = await addFile()
    await replace(f, 'v1', [{ index: 0, page: 1, text: 'a' }, { index: 1, page: 1, text: 'b' }])
    // The second chunk repeats an index: the insert fails after the delete has run, and the delete rolls back with it.
    await expect(replace(f, 'v2', [{ index: 0, page: 1, text: 'new' }, { index: 0, page: 2, text: 'dup' }])).rejects.toThrow(/duplicate key/)
    expect(await stored(f)).toEqual([{ chunk_index: 0, text: 'a' }, { chunk_index: 1, text: 'b' }])
    expect(await version(f)).toEqual([{ extractor_version: 'v1' }])

    await replace(f, 'v2', [{ index: 0, page: null, text: 'only' }])
    expect(await stored(f)).toEqual([{ chunk_index: 0, text: 'only' }])
    expect(await version(f)).toEqual([{ extractor_version: 'v2' }])
  })

  it('checks indexes, pages, text length and the extractor version', async () => {
    const f = await addFile()
    await expect(replace(f, 'v1', [{ index: -1, page: 1, text: 'a' }])).rejects.toThrow(/check constraint/)
    await expect(replace(f, 'v1', [{ index: 0, page: 0, text: 'a' }])).rejects.toThrow(/check constraint/)
    await expect(replace(f, 'v1', [{ index: 0, page: 1, text: 'x'.repeat(10_001) }])).rejects.toThrow(/check constraint/)
    await expect(replace(f, '', [])).rejects.toThrow(/check constraint/)
    await expect(replace(f, 'v'.repeat(101), [])).rejects.toThrow(/check constraint/)
    expect(await version(f)).toEqual([])
  })

  it("a file's chunks go when the file goes", async () => {
    const f = await addFile()
    await replace(f, 'v1', [{ index: 0, page: 1, text: 'a' }])
    await t.sql.query(`delete from files where id = $1`, [f])
    expect(await stored(f)).toEqual([])
    expect(await version(f)).toEqual([])
  })

  it('whoever can read the file can read its chunks; nobody else, and no client writes', async () => {
    const f = await addFile()
    await replace(f, 'v1', [{ index: 0, page: 1, text: 'a' }])
    expect(await as(BO, `select chunk_index, page, text from file_chunks where file_id = $1`, [f])).toEqual([{ chunk_index: 0, page: 1, text: 'a' }])
    expect(await as(BO, `select extractor_version from file_extractions where file_id = $1`, [f])).toEqual([{ extractor_version: 'v1' }])
    expect(await as(CY, `select * from file_chunks where file_id = $1`, [f])).toEqual([])
    expect(await as(CY, `select * from file_extractions where file_id = $1`, [f])).toEqual([])

    expect(await fails(ANA, `insert into file_chunks (file_id, chunk_index, text) values ($1, 5, 'spoofed')`, [f])).toMatch(/permission denied/)
    expect(await fails(ANA, `update file_chunks set text = 'spoofed' where file_id = $1`, [f])).toMatch(/permission denied/)
    expect(await fails(ANA, `delete from file_chunks where file_id = $1`, [f])).toMatch(/permission denied/)
    expect(await fails(ANA, `update file_extractions set extractor_version = 'x' where file_id = $1`, [f])).toMatch(/permission denied/)
    expect(await fails(ANA, `select public.replace_file_chunks($1, 'v9', '[]'::jsonb)`, [f])).toMatch(/permission denied/)
    expect(await fails(null, `select * from file_chunks`)).toMatch(/permission denied/)
    expect(await fails(null, `select * from file_extractions`)).toMatch(/permission denied/)
  })
})
