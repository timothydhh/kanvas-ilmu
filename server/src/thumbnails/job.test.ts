import { beforeEach, describe, expect, it } from 'vitest'
import type { Project, Workspace } from '../../../src/shared/api'
import type { Op, OpBatch } from '../../../src/shared/ops'
import type { BoardSnapshot } from '../../../src/shared/types'
import { createApp } from '../app'
import type { VerifyToken } from '../auth'
import { loadConfig } from '../config'
import { HttpError } from '../errors'
import { createTestDb, type TestDb } from '../db/testDb'
import { memoryStorage, StorageError, type ObjectStorage } from '../files/storage'
import { createQueue, type Queue } from '../queue/queue'
import { registerThumbnailJob, renderProjectThumbnail, scheduleThumbnail, signThumbnail, THUMBNAIL_JOB } from './job'
import { renderThumbnailSvg } from './render'

/** B1.7: thumbnails rendered by a queued job after saves, stored privately, listed as signed URLs. PGlite + memory storage. */

const ANA = '00000000-0000-0000-0000-0000000000a1'
const BO = '00000000-0000-0000-0000-0000000000b1'

let t: TestDb
let storage: ReturnType<typeof memoryStorage>
let projectId: string
let boardId: string
let workspaceId: string

const SNAP: BoardSnapshot = {
  clusters: [{ id: 'c1', name: 'Box', x: 0, y: 0, w: 400, h: 300, theme: 'indigo' }],
  nodes: [{ id: 'n1', clusterId: 'c1', kind: 'concept', title: 'A', x: 20, y: 40 }],
  edges: [],
}

const setBoard = (id: string, version: number, snapshot: BoardSnapshot) =>
  t.sql.query(`update boards set version = $2, snapshot = $3::jsonb where id = $1`, [id, version, JSON.stringify(snapshot)])
const thumbPath = async (id = projectId) => (await t.sql.query<{ thumbnail_path: string | null }>(`select thumbnail_path from projects where id = $1`, [id])).rows[0].thumbnail_path
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

beforeEach(async () => {
  t = await createTestDb()
  storage = memoryStorage()
  await t.addUser(ANA, 'ana@x.co')
  await t.addUser(BO, 'bo@x.co')
  workspaceId = (await t.sql.query<{ id: string }>(`select id from workspaces where created_by = $1`, [ANA])).rows[0].id
  projectId = (await t.sql.query<{ id: string }>(`insert into projects (workspace_id, name, type, created_by) values ($1, 'NLP', 'study', $2) returning id`, [workspaceId, ANA])).rows[0].id
  boardId = (await t.sql.query<{ id: string }>(`insert into boards (project_id, name, created_at) values ($1, 'Main', now() - interval '1 day') returning id`, [projectId])).rows[0].id
})

describe('renderProjectThumbnail', () => {
  it('stores the board as a private SVG and points the project at it', async () => {
    await setBoard(boardId, 3, SNAP)
    await renderProjectThumbnail({ sql: t.sql, storage }, boardId)
    const path = await thumbPath()
    expect(path).toBe(`thumbnails/${projectId}/${boardId}-v3.svg`)
    const obj = storage.objects.get(path!)!
    expect(obj.contentType).toBe('image/svg+xml')
    expect(text(obj.bytes)).toBe(renderThumbnailSvg(SNAP))
    expect(text(obj.bytes)).toContain('width="400" height="240"')
  })

  it('does nothing when the thumbnail is already at the board version (re-run)', async () => {
    await setBoard(boardId, 1, SNAP)
    await renderProjectThumbnail({ sql: t.sql, storage }, boardId)
    await renderProjectThumbnail({ sql: t.sql, storage }, boardId)
    expect(storage.objects.size).toBe(1)
  })

  it('replaces the old object when the board moves on', async () => {
    await setBoard(boardId, 1, SNAP)
    await renderProjectThumbnail({ sql: t.sql, storage }, boardId)
    await setBoard(boardId, 2, { ...SNAP, nodes: [] })
    await renderProjectThumbnail({ sql: t.sql, storage }, boardId)
    expect(await thumbPath()).toBe(`thumbnails/${projectId}/${boardId}-v2.svg`)
    expect([...storage.objects.keys()]).toEqual([`thumbnails/${projectId}/${boardId}-v2.svg`])
  })

  it('finishes a render whose upload already happened before a crash', async () => {
    await setBoard(boardId, 1, SNAP)
    await storage.put(`thumbnails/${projectId}/${boardId}-v1.svg`, new TextEncoder().encode('<svg/>'), 'image/svg+xml')
    await renderProjectThumbnail({ sql: t.sql, storage }, boardId)
    expect(await thumbPath()).toBe(`thumbnails/${projectId}/${boardId}-v1.svg`)
  })

  it('renders again when the board was saved while it was rendering', async () => {
    await setBoard(boardId, 1, SNAP)
    let raced = false
    const racy: ObjectStorage = {
      ...storage,
      async put(path, bytes, type) {
        await storage.put(path, bytes, type)
        if (!raced) (raced = true), await setBoard(boardId, 2, { ...SNAP, nodes: [] })
      },
    }
    await renderProjectThumbnail({ sql: t.sql, storage: racy }, boardId)
    expect(await thumbPath()).toBe(`thumbnails/${projectId}/${boardId}-v2.svg`)
    expect(text(storage.objects.get(`thumbnails/${projectId}/${boardId}-v2.svg`)!.bytes)).toBe(renderThumbnailSvg({ ...SNAP, nodes: [] }))
  })

  it('only the project\'s first board makes its thumbnail', async () => {
    const second = (await t.sql.query<{ id: string }>(`insert into boards (project_id, name) values ($1, 'Second') returning id`, [projectId])).rows[0].id
    await setBoard(second, 5, SNAP)
    await renderProjectThumbnail({ sql: t.sql, storage }, second)
    expect(await thumbPath()).toBeNull()
    expect(storage.objects.size).toBe(0)
  })

  it('ignores a board that no longer exists', async () => {
    await renderProjectThumbnail({ sql: t.sql, storage }, '00000000-0000-0000-0000-00000000dead')
    expect(storage.objects.size).toBe(0)
  })

  it('lets a failed upload fail the job, so the queue retries it', async () => {
    await setBoard(boardId, 1, SNAP)
    const broken: ObjectStorage = { ...storage, put: async () => { throw new StorageError('upload failed (500)', 500) } }
    await expect(renderProjectThumbnail({ sql: t.sql, storage: broken }, boardId)).rejects.toThrow('upload failed')
    expect(await thumbPath()).toBeNull()
  })
})

describe('scheduleThumbnail', () => {
  it('debounces: saves in a burst share one queued job, delayed', async () => {
    const q = createQueue(t.sql)
    const before = Date.now()
    const a = await scheduleThumbnail(q, boardId, 10_000)
    const b = await scheduleThumbnail(q, boardId, 10_000)
    expect(b).toBe(a)
    const { rows } = await t.sql.query<{ kind: string; payload: unknown; run_at: Date }>(`select kind, payload, run_at from queue_jobs`)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: THUMBNAIL_JOB, payload: { boardId } })
    expect(new Date(rows[0].run_at).getTime()).toBeGreaterThanOrEqual(before + 10_000)
  })
})

// ------------------------------------------------------------- over HTTP

const verifyToken: VerifyToken = async (token) => {
  if (![ANA, BO].includes(token)) throw new HttpError('unauthorized', 'invalid access token')
  return { id: token, email: null, token }
}
const config = loadConfig({ NODE_ENV: 'test' })
let seq = 0
const addNode = (id: string): Op => ({ op: 'add_node', id, clusterId: null, kind: 'concept', title: id, x: 10, y: 10 })
const batch = (ops: Op[], baseVersion: number): OpBatch => ({
  batchId: `b-${++seq}`, schemaVersion: 1, boardId, author: { type: 'user', id: ANA }, ops, state: 'applied', baseVersion, createdAt: '2026-12-03T10:00:00Z',
})

function harness(over: { storage?: ObjectStorage | null; queue?: Queue | null } = {}) {
  // The worker's clock runs a minute ahead, so debounced jobs are ready immediately.
  const worker = createQueue(t.sql, { now: () => new Date(Date.now() + 60_000) })
  const st = over.storage !== undefined ? over.storage : storage
  if (st) registerThumbnailJob(worker, { sql: t.sql, storage: st })
  const app = createApp(config, { verifyToken, sql: t.sql, storage: st, queue: over.queue !== undefined ? over.queue : createQueue(t.sql) })
  const call = async <T>(method: string, path: string, body?: unknown, user = ANA) => {
    const res = await app.request(path, {
      method,
      headers: { Authorization: `Bearer ${user}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { status: res.status, body: (await res.json()) as T }
  }
  return { worker, call }
}

describe('after a save', () => {
  it('queues one job for a burst of saves; the listing then has a signed thumbnailUrl', async () => {
    const { worker, call } = harness()
    expect((await call('POST', `/boards/${boardId}/ops`, batch([addNode('n1')], 0))).status).toBe(200)
    expect((await call('POST', `/boards/${boardId}/ops`, batch([addNode('n2')], 1))).status).toBe(200)
    expect((await t.sql.query(`select 1 from queue_jobs where kind = $1`, [THUMBNAIL_JOB])).rows).toHaveLength(1)

    // Before the job runs there is no thumbnail yet, and the dashboard falls back.
    expect((await call<Project[]>('GET', `/workspaces/${workspaceId}/projects`)).body[0].thumbnailUrl).toBeUndefined()

    expect(await worker.runOnce()).toBe(true)
    const path = `thumbnails/${projectId}/${boardId}-v2.svg`
    expect(await thumbPath()).toBe(path)
    const listed = (await call<Project[]>('GET', `/workspaces/${workspaceId}/projects`)).body
    expect(listed[0].thumbnailUrl).toBe(`memory://${path}?expires=3600`)
    expect((await call<Project>('GET', `/projects/${projectId}`)).body.thumbnailUrl).toBe(`memory://${path}?expires=3600`)
  })

  it('shows the thumbnail to every member, not only the editor who saved', async () => {
    const { worker, call } = harness()
    await t.sql.query(`insert into project_members (project_id, user_id, role) values ($1, $2, 'viewer')`, [projectId, BO])
    await call('POST', `/boards/${boardId}/ops`, batch([addNode('n1')], 0))
    await worker.runOnce()
    const bo = (await call<Project>('GET', `/projects/${projectId}`, undefined, BO)).body
    expect(bo.thumbnailUrl).toMatch(/^memory:\/\/thumbnails\//)
    const ws = (await call<Workspace[]>('GET', '/workspaces', undefined, BO)).body
    expect(ws.some((w) => w.id === workspaceId)).toBe(true)
  })

  it('a re-sent batch does not queue another render', async () => {
    const { worker, call } = harness()
    const b = batch([addNode('n1')], 0)
    await call('POST', `/boards/${boardId}/ops`, b)
    await worker.runOnce()
    expect((await call<{ duplicate: boolean }>('POST', `/boards/${boardId}/ops`, b)).body.duplicate).toBe(true)
    expect((await t.sql.query(`select 1 from queue_jobs where status = 'queued'`)).rows).toHaveLength(0)
  })

  it('a save still succeeds when queueing the render fails', async () => {
    const failing: Queue = { ...createQueue(t.sql), enqueue: async () => { throw new Error('db down') } }
    const { call } = harness({ queue: failing })
    const errors: unknown[] = []
    const orig = console.error
    console.error = (...a: unknown[]) => void errors.push(a)
    try {
      expect((await call('POST', `/boards/${boardId}/ops`, batch([addNode('n1')], 0))).status).toBe(200)
    } finally {
      console.error = orig
    }
    expect(errors).toHaveLength(1)
  })

  it('with the shared queue but no storage, saves schedule no render (it would have no handler)', async () => {
    const { call } = harness({ storage: null })
    expect((await call('POST', `/boards/${boardId}/ops`, batch([addNode('n1')], 0))).status).toBe(200)
    expect((await t.sql.query(`select 1 from queue_jobs`)).rows).toHaveLength(0)
  })

  it('without a queue, saves work and nothing is scheduled', async () => {
    const { call } = harness({ queue: null })
    expect((await call('POST', `/boards/${boardId}/ops`, batch([addNode('n1')], 0))).status).toBe(200)
    expect((await t.sql.query(`select 1 from queue_jobs`)).rows).toHaveLength(0)
  })
})

describe('thumbnailUrl in listings', () => {
  it('is left out when signing fails, without failing the listing', async () => {
    await setBoard(boardId, 1, SNAP)
    await renderProjectThumbnail({ sql: t.sql, storage }, boardId)
    const unsigned: ObjectStorage = { ...storage, signedUrl: async () => { throw new StorageError('signing failed (500)', 500) } }
    const { call } = harness({ storage: unsigned })
    const orig = console.error
    console.error = () => {}
    try {
      const res = await call<Project[]>('GET', `/workspaces/${workspaceId}/projects`)
      expect(res.status).toBe(200)
      expect(res.body[0].thumbnailUrl).toBeUndefined()
    } finally {
      console.error = orig
    }
  })

  it('is left out when storage is not configured', async () => {
    await t.sql.query(`update projects set thumbnail_path = 'thumbnails/x.svg' where id = $1`, [projectId])
    const { call } = harness({ storage: null })
    expect((await call<Project[]>('GET', `/workspaces/${workspaceId}/projects`)).body[0].thumbnailUrl).toBeUndefined()
  })
})

describe("a thumbnail_path outside the project's own prefix (review on #103)", () => {
  // The column is server-only since 20261204000000, but the code checks too: thumbnails share the
  // bucket with uploads, so a foreign path must never be signed or deleted.
  const OTHER = '00000000-0000-0000-0000-00000000f00d'
  const FOREIGN = `${OTHER}/secret.pdf`

  beforeEach(async () => {
    await storage.put(FOREIGN, new TextEncoder().encode('%PDF'), 'application/pdf')
    await t.sql.query(`update projects set thumbnail_path = $2 where id = $1`, [projectId, FOREIGN])
  })

  it('is not signed in listings', async () => {
    const { call } = harness()
    expect((await call<Project[]>('GET', `/workspaces/${workspaceId}/projects`)).body[0].thumbnailUrl).toBeUndefined()
    expect((await call<Project>('GET', `/projects/${projectId}`)).body.thumbnailUrl).toBeUndefined()
  })

  it("another project's thumbnail prefix, or a path that climbs out of ours, is foreign too", async () => {
    await storage.put(`thumbnails/${OTHER}/b-v1.svg`, new TextEncoder().encode('<svg/>'), 'image/svg+xml')
    expect(await signThumbnail(storage, projectId, `thumbnails/${OTHER}/b-v1.svg`)).toBeUndefined()
    expect(await signThumbnail(storage, projectId, `thumbnails/${projectId}/../${OTHER}/b-v1.svg`)).toBeUndefined()
    await storage.put(`thumbnails/${projectId}/b-v1.svg`, new TextEncoder().encode('<svg/>'), 'image/svg+xml')
    expect(await signThumbnail(storage, projectId, `thumbnails/${projectId}/b-v1.svg`)).toMatch(/^memory:\/\//)
  })

  it('is not deleted when the render replaces it', async () => {
    await setBoard(boardId, 1, SNAP)
    await renderProjectThumbnail({ sql: t.sql, storage }, boardId)
    expect(await thumbPath()).toBe(`thumbnails/${projectId}/${boardId}-v1.svg`)
    expect(storage.objects.has(FOREIGN)).toBe(true)
  })
})
