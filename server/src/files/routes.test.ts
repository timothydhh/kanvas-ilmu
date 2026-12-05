import { beforeAll, describe, expect, it } from 'vitest'
import type { FileRef, Project, Workspace } from '../../../src/shared/api'
import { createApp } from '../app'
import type { VerifyToken } from '../auth'
import { loadConfig } from '../config'
import { HttpError } from '../errors'
import { createTestDb, type TestDb } from '../db/testDb'
import { safeName } from './routes'
import { memoryStorage, supabaseStorage, StorageError } from './storage'

const ANA = '00000000-0000-0000-0000-0000000000a1' // owner
const BO = '00000000-0000-0000-0000-0000000000b1' // viewer
const CY = '00000000-0000-0000-0000-0000000000c1' // outsider

let t: TestDb
let projectId: string
const storage = memoryStorage()

const verifyToken: VerifyToken = async (token) => {
  if (![ANA, BO, CY].includes(token)) throw new HttpError('unauthorized', 'invalid access token')
  return { id: token, email: null, token }
}
const config = loadConfig({ NODE_ENV: 'test', MAX_FILE_BYTES: '2000' })
const app = () => createApp(config, { verifyToken, sql: t.sql, storage })

function upload(user: string, file: File | string | null, pid = projectId) {
  const form = new FormData()
  if (file instanceof File) form.append('file', file)
  else if (typeof file === 'string') form.append('file', file)
  return app().request(`/projects/${pid}/files`, { method: 'POST', headers: { Authorization: `Bearer ${user}` }, body: form })
}
const get = (user: string, id: string) => app().request(`/files/${id}`, { headers: { Authorization: `Bearer ${user}` } })
const pdf = (name = 'Week 1 slides.pdf', size = 500) => new File([new Uint8Array(size).fill(37)], name, { type: 'application/pdf' })

beforeAll(async () => {
  t = await createTestDb()
  await t.addUser(ANA, 'ana@x.co')
  await t.addUser(BO, 'bo@x.co')
  await t.addUser(CY, 'cy@x.co')
  const auth = { headers: { Authorization: `Bearer ${ANA}`, 'Content-Type': 'application/json' } }
  const ws = ((await (await app().request('/workspaces', auth)).json()) as Workspace[])[0].id
  const res = await app().request('/projects', { method: 'POST', ...auth, body: JSON.stringify({ workspaceId: ws, folderId: null, name: 'NLP', type: 'study' }) })
  projectId = ((await res.json()) as Project).id
  await t.sql.query(`insert into project_members (project_id, user_id, role) values ($1, $2, 'viewer')`, [projectId, BO])
})

describe('POST /projects/:id/files', () => {
  it('stores an editor\'s upload privately and returns a signed URL', async () => {
    const res = await upload(ANA, pdf())
    expect(res.status).toBe(201)
    const ref = (await res.json()) as FileRef
    expect(ref).toMatchObject({ projectId, name: 'Week 1 slides.pdf', mimeType: 'application/pdf', sizeBytes: 500, status: 'ready' })
    expect(ref.url).toBe(`memory://${projectId}/${ref.id}.pdf?expires=3600`)
    expect(storage.objects.get(`${projectId}/${ref.id}.pdf`)?.bytes.length).toBe(500)
  })

  it('stores names Supabase would reject under an id key, and keeps the display name (review on #60)', async () => {
    const awkward = ['Lecture #3.pdf', 'Résumé.pdf', 'notes [final].pdf', '100% done.pdf', '~$draft.pdf', 'week 1 – intro.pdf', '講義.pdf', 'Screenshot 9.41.10\u202fAM.pdf']
    for (const name of awkward) {
      const res = await upload(ANA, pdf(name))
      expect(res.status, name).toBe(201)
      const ref = (await res.json()) as FileRef
      expect(ref.name).toBe(name.normalize('NFC'))
    }
    for (const key of storage.objects.keys()) expect(key).toMatch(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/)
  })

  it('falls back to the extension when the browser sends no type or a generic one', async () => {
    const md = (await upload(ANA, new File(['# Notes'], 'notes.md', { type: '' }))).status
    const docx = (await upload(ANA, new File(['PK'], 'essay.docx', { type: 'application/octet-stream' }))).status
    const exe = (await upload(ANA, new File(['MZ'], 'tool.exe', { type: '' }))).status
    expect([md, docx, exe]).toEqual([201, 201, 415])
    const types = [...storage.objects.entries()].filter(([k]) => /\.(md|docx)$/.test(k)).map(([, o]) => o.contentType)
    expect(types.sort()).toEqual([
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/markdown',
    ])
  })

  it('memoryStorage enforces Supabase\'s key rule and can read bytes back', async () => {
    const s = memoryStorage()
    await expect(s.put('p/Lecture #3.pdf', new Uint8Array(1), 'application/pdf')).rejects.toThrow(/invalid key/)
    await s.put('p/f.pdf', new Uint8Array([1, 2]), 'application/pdf')
    expect([...(await s.get('p/f.pdf'))]).toEqual([1, 2])
  })

  it('checks roles: viewers 403, outsiders 404', async () => {
    expect((await upload(BO, pdf())).status).toBe(403)
    expect((await upload(CY, pdf())).status).toBe(404)
    expect((await upload(ANA, pdf(), 'not-a-uuid')).status).toBe(404)
  })

  it('rejects missing, empty, oversized, and unsupported files', async () => {
    expect((await upload(ANA, null)).status).toBe(400)
    expect((await upload(ANA, 'just text')).status).toBe(400)
    expect((await upload(ANA, pdf('empty.pdf', 0))).status).toBe(400)
    expect((await upload(ANA, pdf('big.pdf', 2500))).status).toBe(413)
    expect((await upload(ANA, new File(['x'], 'run.exe', { type: 'application/x-msdownload' }))).status).toBe(415)
    expect((await upload(ANA, new File(['x'], 'fake.exe', { type: 'application/pdf' }))).status).toBe(415) // type and extension must agree
  })

  it('keeps names safe for storage paths', () => {
    // No separators survive, so a name can never climb out of `<project>/<file id>/`.
    for (const evil of ['../../etc/passwd', '..\\..\\x', '/abs/path', '.hidden']) {
      const n = safeName(evil)
      expect(n, evil).not.toMatch(/[/\\]/)
      expect(n.startsWith('.'), evil).toBe(false)
    }
    expect(safeName('a\\b/c.pdf')).toBe('a_b_c.pdf')
    expect(safeName('')).toBe('file')
    expect(safeName(`${'x'.repeat(200)}.pdf`)).toHaveLength(120)
  })

  it('JSON routes keep the small body cap', async () => {
    const small = createApp(loadConfig({ NODE_ENV: 'test', MAX_BODY_BYTES: '100' }), { verifyToken, sql: t.sql, storage })
    const res = await small.request('/projects', { method: 'POST', headers: { Authorization: `Bearer ${ANA}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(200) }) })
    expect(res.status).toBe(413)
  })
})

describe('GET /files/:id', () => {
  it('members get a fresh signed URL; outsiders get 404', async () => {
    const ref = (await (await upload(ANA, pdf('notes.pdf'))).json()) as FileRef
    const res = await get(BO, ref.id)
    expect(res.status).toBe(200)
    expect(((await res.json()) as FileRef).url).toContain(`${ref.id}.pdf`)
    expect((await get(CY, ref.id)).status).toBe(404)
    expect((await get(ANA, '00000000-0000-0000-0000-000000000000')).status).toBe(404)
  })

  it('answers 503 when storage is not configured', async () => {
    const none = createApp(config, { verifyToken, sql: t.sql, storage: null })
    expect((await none.request(`/projects/${projectId}/files`, { method: 'POST', headers: { Authorization: `Bearer ${ANA}` }, body: new FormData() })).status).toBe(503)
  })
})

describe('supabaseStorage', () => {
  it('uses the Storage REST API with the service key and a private bucket', async () => {
    const calls: { url: string; method: string; headers: Record<string, string>; body?: unknown }[] = []
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method!, headers: init.headers as Record<string, string>, body: init.body })
      if (url.includes('/object/sign/')) return new Response(JSON.stringify({ signedURL: '/object/sign/files/p/f/a%20b.pdf?token=abc' }))
      return new Response('{}')
    }) as typeof fetch
    const s = supabaseStorage({ url: 'https://ref.supabase.co/', serviceKey: 'service-key-123456789012', bucket: 'files', fetch: fake })
    await s.put('p/f/a b.pdf', new Uint8Array([1]), 'application/pdf')
    const signed = await s.signedUrl('p/f/a b.pdf', 3600)
    expect(calls[0]).toMatchObject({ url: 'https://ref.supabase.co/storage/v1/object/files/p/f/a%20b.pdf', method: 'POST' })
    expect(calls[0].headers).toMatchObject({ Authorization: 'Bearer service-key-123456789012', 'Content-Type': 'application/pdf', 'x-upsert': 'false' })
    expect(calls[1]).toMatchObject({ url: 'https://ref.supabase.co/storage/v1/object/sign/files/p/f/a%20b.pdf', body: JSON.stringify({ expiresIn: 3600 }) })
    expect(signed).toBe('https://ref.supabase.co/storage/v1/object/sign/files/p/f/a%20b.pdf?token=abc')
  })

  it('turns HTTP failures into StorageError', async () => {
    const s = supabaseStorage({ url: 'https://ref.supabase.co', serviceKey: 'service-key-123456789012', bucket: 'files', fetch: (async () => new Response('no', { status: 403 })) as typeof fetch })
    await expect(s.put('x', new Uint8Array([1]), 'text/plain')).rejects.toBeInstanceOf(StorageError)
  })
})

describe('GET /files/:id/pages (#186)', () => {
  it('draws each PDF page once, returns signed WebP URLs with real sizes, and [] for other types', async () => {
    const { makePdf } = await import('../ai/extract/testFiles')
    const bytes = makePdf([['Photosynthesis'], ['Calvin cycle']])
    const big = loadConfig({ NODE_ENV: 'test', MAX_FILE_BYTES: '200000' })
    const appBig = createApp(big, { verifyToken, sql: t.sql, storage })
    const form = new FormData()
    form.append('file', new File([bytes], 'bio.pdf', { type: 'application/pdf' }))
    const ref = (await (await appBig.request(`/projects/${projectId}/files`, { method: 'POST', headers: { Authorization: `Bearer ${ANA}` }, body: form })).json()) as FileRef
    const pagesOf = async (user: string, id: string) => appBig.request(`/files/${id}/pages`, { headers: { Authorization: `Bearer ${user}` } })

    const res = await pagesOf(BO, ref.id)
    expect(res.status).toBe(200)
    const pages = (await res.json()) as { page: number; imageUrl: string; width: number; height: number }[]
    expect(pages.map((p) => p.page)).toEqual([1, 2])
    expect(pages[0].width).toBe(1200)
    expect(pages[0].height).toBeGreaterThan(0)
    expect(pages[0].imageUrl).toBe(`memory://${projectId}/${ref.id}.pages/1.webp?expires=3600`)
    const webp = storage.objects.get(`${projectId}/${ref.id}.pages/1.webp`)?.bytes
    expect(new TextDecoder().decode(webp?.slice(8, 12))).toBe('WEBP')

    // A second call reads the manifest instead of drawing again.
    const first = storage.objects.get(`${projectId}/${ref.id}.pages/2.webp`)
    expect(((await (await pagesOf(ANA, ref.id)).json()) as unknown[]).length).toBe(2)
    expect(storage.objects.get(`${projectId}/${ref.id}.pages/2.webp`)).toBe(first)

    expect((await pagesOf(CY, ref.id)).status).toBe(404)
    const png = (await (await upload(ANA, new File([new Uint8Array(10)], 'p.png', { type: 'image/png' }))).json()) as FileRef
    expect(await (await pagesOf(ANA, png.id)).json()).toEqual([])
  })
})

describe('text extraction on upload (C1.2, #125)', () => {
  it('queues extract_file for a document, so its chunks are stored once the task runs; images and failures are skipped', async () => {
    const { createQueue } = await import('../queue/queue')
    const { createPgAiPorts } = await import('../aiPorts/pgPorts')
    const { registerExtractFileJob } = await import('../aiPorts/extractJob')
    const queue = createQueue(t.sql)
    const ports = createPgAiPorts({ sql: t.sql, storage, queue, maxFileBytes: 2000 })
    registerExtractFileJob(queue, ports)
    const withQueue = createApp(config, { verifyToken, sql: t.sql, storage, queue })
    const send = (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return withQueue.request(`/projects/${projectId}/files`, { method: 'POST', headers: { Authorization: `Bearer ${ANA}` }, body: form })
    }

    const doc = await send(new File(['# Photosynthesis\n\nLight reactions make ATP and NADPH in the thylakoid.'], 'notes.md', { type: 'text/markdown' }))
    expect(doc.status).toBe(201)
    const { id } = (await doc.json()) as FileRef
    expect(await ports.chunks.list({ id: ANA }, id)).toBeNull()
    while (await queue.runOnce()) { /* run the queued extraction */ }
    const chunks = await ports.chunks.list({ id: ANA }, id)
    expect(chunks?.chunks.map((c) => c.text).join(' ')).toContain('thylakoid')

    // An image gets no extraction task.
    const before = (await t.sql.query<{ n: number }>(`select count(*)::int as n from queue_jobs`)).rows[0].n
    expect((await send(new File([new Uint8Array(10)], 'photo.png', { type: 'image/png' }))).status).toBe(201)
    expect((await t.sql.query<{ n: number }>(`select count(*)::int as n from queue_jobs`)).rows[0].n).toBe(before)
  })

  it("doesn't fail the upload when queuing fails", async () => {
    const broken = { enqueue: async () => { throw new Error('queue down') }, handle() {}, runOnce: async () => false, start() {}, stop: async () => {} }
    const errors = console.error
    console.error = () => {}
    try {
      const form = new FormData()
      form.append('file', new File(['plain notes'], 'notes.txt', { type: 'text/plain' }))
      const res = await createApp(config, { verifyToken, sql: t.sql, storage, queue: broken }).request(`/projects/${projectId}/files`, { method: 'POST', headers: { Authorization: `Bearer ${ANA}` }, body: form })
      expect(res.status).toBe(201)
    } finally {
      console.error = errors
    }
  })
})

describe('page images drawn in the background after upload (#186)', () => {
  it('queues render_pages on a PDF upload, so the pages are stored before anyone asks', async () => {
    const { createQueue } = await import('../queue/queue')
    const { registerRenderPagesJob } = await import('./pages')
    const { makePdf } = await import('../ai/extract/testFiles')
    const queue = createQueue(t.sql)
    registerRenderPagesJob(queue, { sql: t.sql, storage })
    queue.handle('extract_file', async () => {})
    const appQ = createApp(loadConfig({ NODE_ENV: 'test', MAX_FILE_BYTES: '200000' }), { verifyToken, sql: t.sql, storage, queue })
    const form = new FormData()
    form.append('file', new File([makePdf([['One'], ['Two'], ['Three']])], 'three.pdf', { type: 'application/pdf' }))
    const ref = (await (await appQ.request(`/projects/${projectId}/files`, { method: 'POST', headers: { Authorization: `Bearer ${ANA}` }, body: form })).json()) as FileRef
    expect(storage.objects.has(`${projectId}/${ref.id}.pages/manifest.json`)).toBe(false)
    while (await queue.runOnce()) { /* run the queued tasks */ }
    expect(storage.objects.has(`${projectId}/${ref.id}.pages/manifest.json`)).toBe(true)
    const res = await appQ.request(`/files/${ref.id}/pages`, { headers: { Authorization: `Bearer ${BO}` } })
    expect(res.status).toBe(200)
    expect(((await res.json()) as unknown[]).length).toBe(3)
  })
})
