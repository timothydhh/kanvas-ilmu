import { randomBytes, randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import type { AiJobFinish, AiJobStatus } from '../ai/ports'
import { describePortsContract } from '../ai/ports.contract'
import { createTestDb, type TestDb } from '../db/testDb'
import { memoryStorage } from '../files/storage'
import { encryptProviderKey } from '../keys/crypto'
import { createQueue } from '../queue/queue'
import { CALLER_KEY, createPgAiPorts } from './pgPorts'

/** Track C's C-4 contract suite against the real ports on PGlite with every migration (B0.10). */

let t: TestDb
const secret = randomBytes(32)
const storage = memoryStorage()
const MAX = 1000

beforeAll(async () => {
  t = await createTestDb()
})

async function seed() {
  const [owner, viewer, stranger] = [randomUUID(), randomUUID(), randomUUID()]
  for (const id of [owner, viewer, stranger]) await t.addUser(id, `${id}@x.co`)
  // Every setup gets its own users and project; the outline cache is global, so start it empty.
  await t.sql.query(`delete from ai_outline_cache`)
  const ws = (await t.sql.query<{ id: string }>(`select workspace_id as id from workspace_members where user_id = $1`, [owner])).rows[0].id
  const projectId = (
    await t.sql.query<{ id: string }>(`insert into projects (workspace_id, name, type, created_by) values ($1, 'Calculus', 'study', $2) returning id`, [ws, owner])
  ).rows[0].id
  await t.sql.query(`insert into project_members (project_id, user_id, role) values ($1, $2, 'viewer')`, [projectId, viewer])
  const boardId = (
    await t.sql.query<{ id: string }>(`insert into boards (project_id, name, version, snapshot) values ($1, 'Main', 3, $2::jsonb) returning id`, [projectId, JSON.stringify(sampleBoard)])
  ).rows[0].id

  const file = async (name: string, mime: string, status: string, bytes: Uint8Array, pageCount: number | null = null) => {
    const id = randomUUID()
    const path = `${projectId}/${id}.${name.split('.').pop()}`
    await t.sql.query(
      `insert into files (id, project_id, name, mime_type, size_bytes, page_count, status, storage_path, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, projectId, name, mime, bytes.byteLength, pageCount, status, path, owner],
    )
    if (bytes.byteLength) await storage.put(path, bytes, mime)
    return id
  }
  const readyBytes = new Uint8Array([37, 80, 68, 70])
  const readyId = await file('lecture-1.pdf', 'application/pdf', 'ready', readyBytes, 2)
  const processingId = await file('slides.pptx', 'application/vnd.ms-powerpoint', 'processing', new Uint8Array())
  const failedId = await file('broken.pdf', 'application/pdf', 'failed', new Uint8Array())
  const hugeId = await file('huge.pdf', 'application/pdf', 'ready', new Uint8Array(MAX + 1))

  const ownerKey = 'sk-ant-test-owner-0123456789'
  await t.sql.query(`insert into provider_connections (user_id, provider, encrypted_key, key_hint) values ($1, 'anthropic', $2, '6789')`, [
    owner,
    encryptProviderKey(secret, owner, 'anthropic', ownerKey),
  ])

  const queue = createQueue(t.sql)
  const logged: unknown[] = []
  const ports = createPgAiPorts({ sql: t.sql, storage, queue, maxFileBytes: MAX, keySecret: secret, logError: (_m, e) => void logged.push(e) })
  return {
    ports,
    owner: { id: owner },
    viewer: { id: viewer },
    stranger: { id: stranger },
    board: { id: boardId, version: 3, snapshot: sampleBoard },
    projectId,
    readyFile: { id: readyId, name: 'lecture-1.pdf', mimeType: 'application/pdf', pageCount: 2, bytes: readyBytes },
    processingFileId: processingId,
    ownerAnthropicKey: ownerKey,
    failedId,
    hugeId,
    logged,
    async readJob(id: string) {
      const { rows } = await t.sql.query<{
        status: AiJobStatus; provider: string | null; model: string | null; tokens_in: number | null; tokens_out: number | null
        cost_usd: string | null; latency_ms: number | null; error_code: string | null; outcome: never
      }>(`select status, provider, model, tokens_in, tokens_out, cost_usd, latency_ms, error_code, outcome from ai_jobs where id = $1`, [id])
      const r = rows[0]
      if (!r) return null
      const result =
        r.status === 'running'
          ? null
          : ({
              status: r.status,
              latencyMs: r.latency_ms ?? 0,
              ...(r.provider ? { provider: r.provider } : {}),
              ...(r.model ? { model: r.model } : {}),
              ...(r.tokens_in !== null ? { tokensIn: r.tokens_in } : {}),
              ...(r.tokens_out !== null ? { tokensOut: r.tokens_out } : {}),
              ...(r.cost_usd !== null ? { costUsd: Number(r.cost_usd) } : {}),
              ...(r.error_code ? { errorCode: r.error_code } : {}),
            } as AiJobFinish)
      return { status: r.status, result, outcome: r.outcome ?? null }
    },
  }
}

describePortsContract('Postgres (B0.10)', seed)

describe('Postgres ports: Track B rules beyond the contract', () => {
  it('keeps stored sources and a fact-check with a message, and adds actions later only for its owner (#205)', async () => {
    const h = await seed()
    const c = await h.ports.conversations.create(h.owner, { boardId: h.board.id })
    const sources = { kind: 'sources' as const, sources: [{ kind: 'url' as const, url: 'https://en.wikipedia.org/wiki/Calvin_cycle', title: 'Calvin cycle' }] }
    const m = await h.ports.conversations.appendMessage(h.owner, c.id, { role: 'friend', text: 'The Calvin cycle fixes CO2.', actions: [sources as never] })
    const check = { kind: 'fact_check' as const, verdict: 'supported' as const, note: 'matches the source' }
    const updated = await h.ports.conversations.addActions!(h.owner, m.id, [check])
    expect(updated.actions).toEqual([sources, check])
    expect((await h.ports.conversations.recentMessages(h.owner, c.id, 1))[0].actions).toEqual([sources, check])
    // Someone else (even a project member) can't touch it, and an unknown id is not found.
    await expect(h.ports.conversations.addActions!(h.viewer, m.id, [check])).rejects.toMatchObject({ code: 'not_found' })
    await expect(h.ports.conversations.addActions!(h.owner, '00000000-0000-0000-0000-000000000000', [check])).rejects.toMatchObject({ code: 'not_found' })
  })

  it("makes a user's first small job in a project free, and only the first (U19)", async () => {
    const h = await seed()
    await t.sql.query(`delete from files where id = any($1::uuid[])`, [[h.failedId, h.hugeId, h.processingFileId]])
    const discounted = async (id: string) => (await t.sql.query<{ d: boolean }>(`select discounted as d from ai_jobs where id = $1`, [id])).rows[0].d
    const first = await h.ports.jobs.start(h.owner, { kind: 'generate_map', boardId: h.board.id, inputRef: { input: 'file', fileId: h.readyFile.id } })
    const second = await h.ports.jobs.start(h.owner, { kind: 'expand_node', boardId: h.board.id, inputRef: { nodeId: 'n1' } })
    expect([await discounted(first.id), await discounted(second.id)]).toEqual([true, false])
    // Another member's first job is theirs to have free, but not over the starter limit.
    await t.sql.query(`update files set page_count = 31 where id = $1`, [h.readyFile.id])
    const big = await h.ports.jobs.start(h.viewer, { kind: 'generate_map', boardId: h.board.id, inputRef: { input: 'file', fileId: h.readyFile.id } })
    expect(await discounted(big.id)).toBe(false)
  })

  it("gives Friend the caller's own mastery on the board, and nobody else's (U21)", async () => {
    const h = await seed()
    const [a, b] = sampleBoard.nodes
    await t.sql.query(
      `insert into user_node_progress (user_id, board_id, node_id, status) values ($1, $3, $4, 'mastered'), ($2, $3, $5, 'learning')`,
      [h.owner.id, h.viewer.id, h.board.id, a.id, b.id],
    )
    expect((await h.ports.boards.get(h.owner, h.board.id, { access: 'read' })).progress).toEqual({ [a.id]: 'mastered' })
    expect((await h.ports.boards.get(h.viewer, h.board.id, { access: 'read' })).progress).toEqual({ [b.id]: 'learning' })
  })

  it('records the page count from the extracted chunks (U16)', async () => {
    const h = await seed()
    await t.sql.query(`update files set page_count = null where id = $1`, [h.readyFile.id])
    await h.ports.chunks.replace(h.owner, h.readyFile.id, 'v1', [
      { index: 0, page: 1, text: 'one' },
      { index: 1, page: 3, text: 'three' },
    ])
    const { rows } = await t.sql.query<{ page_count: number }>(`select page_count from files where id = $1`, [h.readyFile.id])
    expect(rows[0].page_count).toBe(3)
  })

  it("refuses a failed file without a retry, and a file over the cap before reading its bytes", async () => {
    const h = await seed()
    await expect(h.ports.files.get(h.owner, h.failedId)).rejects.toMatchObject({ code: 'invalid_input', retryable: false })
    await expect(h.ports.files.get(h.owner, h.hugeId)).rejects.toMatchObject({ code: 'invalid_input', retryable: false })
    // The processing file has no object at all: the status check must come before the read.
    await expect(h.ports.files.get(h.owner, h.processingFileId)).rejects.toMatchObject({ code: 'conflict' })
  })

  it('records the caller with a queued task, so the handler can act as that user', async () => {
    const h = await seed()
    const { id } = await h.ports.queue.enqueue(h.owner, { kind: 'extract_file', payload: { fileId: h.readyFile.id } })
    const { rows } = await t.sql.query<{ payload: Record<string, unknown> }>(`select payload from queue_jobs where id = $1`, [id])
    expect(rows[0].payload).toEqual({ fileId: h.readyFile.id, [CALLER_KEY]: { id: h.owner.id } })
  })

  it("never returns another user's key, and falls back to the platform key if a row can't be decrypted", async () => {
    const h = await seed()
    // Copy the owner's encrypted key to the stranger: it's bound to the owner, so it won't open.
    await t.sql.query(
      `insert into provider_connections (user_id, provider, encrypted_key) select $2, provider, encrypted_key from provider_connections where user_id = $1`,
      [h.owner.id, h.stranger.id],
    )
    expect(await h.ports.keys.providerKey(h.stranger, 'anthropic')).toBeNull()
    expect(h.logged).toHaveLength(1)
    const noSecret = createPgAiPorts({ sql: t.sql, storage, queue: createQueue(t.sql), maxFileBytes: MAX })
    expect(await noSecret.keys.providerKey(h.owner, 'anthropic')).toBeNull() // BYOK off without the secret
  })

  it('a member removed from the project loses their conversations too', async () => {
    const h = await seed()
    const c = await h.ports.conversations.create(h.viewer, { projectId: h.projectId })
    await t.sql.query(`delete from project_members where project_id = $1 and user_id = $2`, [h.projectId, h.viewer.id])
    await expect(h.ports.conversations.get(h.viewer, c.id)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('lets every member who can read the file read its chunks, and drops them with the file', async () => {
    const h = await seed()
    const chunks = [{ index: 0, page: 1, text: 'Limits.' }]
    await h.ports.chunks.replace(h.owner, h.readyFile.id, 'v1', chunks)
    expect(await h.ports.chunks.list(h.viewer, h.readyFile.id)).toEqual({ extractorVersion: 'v1', chunks })
    await t.sql.query(`delete from files where id = $1`, [h.readyFile.id])
    await expect(h.ports.chunks.list(h.owner, h.readyFile.id)).rejects.toMatchObject({ code: 'not_found' })
    expect((await t.sql.query(`select 1 from file_chunks where file_id = $1`, [h.readyFile.id])).rows).toEqual([])
  })
})
