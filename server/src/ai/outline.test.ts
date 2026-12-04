import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { AiStreamEvent } from '../../../src/shared/ai'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { checkBatch, type Op, type OpBatch } from '../../../src/shared/ops'
import { EXTRACTOR_VERSION } from './extract'
import { MATERIAL_MAX_CHARS } from './extract/material'
import { makePdf, MIME } from './extract/testFiles'
import { FakeModelAdapter } from './fakeModel'
import { MemoryAiPorts } from './memoryPorts'
import type { ModelAdapter, StructuredRequest } from './model'
import { fileHashOf, outlineCacheKey } from './outline'
import { OUTLINE_PROMPT_VERSION } from './prompts'
import { createAiRoutes, type AiEnv } from './routes'

// C1.9: the outline cache. Regenerating the same file makes no model call and costs nothing.

const OWNER = 'u-owner'
const PDF = makePdf([['Cells', 'Cells make energy.'], ['Mitochondria hold the enzymes.']])
const HASH = createHash('sha256').update(PDF).digest('hex')

/** The fake with a price, so a miss visibly costs something. */
function priced(fake: FakeModelAdapter, costUsd = 0.012): ModelAdapter {
  return {
    provider: null,
    model: fake.model,
    generate: async <T>(request: StructuredRequest<T>) => {
      const res = await fake.generate(request)
      return { ...res, usage: { ...res.usage, costUsd } }
    },
  }
}

function setup() {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: sampleBoard, version: 2, members: { [OWNER]: 'owner' } })
  ports.addFile({ id: 'f-pdf', name: 'cells.pdf', mimeType: MIME.pdf, bytes: PDF, readers: [OWNER] })
  return { ports, fake: new FakeModelAdapter() }
}

function appFor(ports: MemoryAiPorts, model: ModelAdapter, logError: (message: string, err: unknown) => void = () => {}, now = () => new Date('2026-12-03T08:00:00Z')) {
  let n = 0
  const app = new Hono<AiEnv>()
  app.use('*', async (c, next) => {
    c.set('user', { id: OWNER })
    await next()
  })
  app.route('/ai', createAiRoutes(ports, { model, newId: (prefix) => `${prefix}-${++n}`, now, logError }))
  return app
}

async function run(app: Hono<AiEnv>, input: unknown = { kind: 'file', fileId: 'f-pdf' }): Promise<AiStreamEvent[]> {
  const res = await app.request('/ai/jobs', {
    method: 'POST',
    body: JSON.stringify({ kind: 'generate_map', boardId: 'b1', baseVersion: 2, input }),
    headers: { 'Content-Type': 'application/json' },
  })
  expect(res.status).toBe(200)
  return (await res.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as AiStreamEvent)
}

const doneBatch = (evs: AiStreamEvent[]): OpBatch => {
  const end = evs[evs.length - 1]
  if (end.type !== 'done' || !end.batch) throw new Error(`stream ended with ${JSON.stringify(end)}`)
  return end.batch
}
const jobIdOf = (evs: AiStreamEvent[]) => (evs[0].type === 'job' ? evs[0].jobId : '')
const usageOf = (evs: AiStreamEvent[]) => evs.find((e) => e.type === 'usage')
const nodesOf = (batch: OpBatch) =>
  batch.ops.flatMap((o: Op) => (o.op === 'add_node' ? [{ title: o.title, takeaway: o.data?.takeaway, sources: o.data?.sources }] : []))

describe('outlineCacheKey', () => {
  it('is the SHA-256 of the bytes, the prompt, extractor and budget versions, and the model', () => {
    expect(fileHashOf(PDF)).toBe(HASH)
    expect(outlineCacheKey(HASH, 'fake')).toEqual({ fileHash: HASH, promptVersion: `${OUTLINE_PROMPT_VERSION}+${EXTRACTOR_VERSION}+${MATERIAL_MAX_CHARS}`, model: 'fake' })
  })
})

describe('POST /ai/jobs: outline cache for file inputs', () => {
  it('serves the same PDF again with no model call, zero tokens and zero cost', async () => {
    const { ports, fake } = setup()
    const app = appFor(ports, priced(fake))

    const first = await run(app)
    expect(fake.calls).toHaveLength(1)
    expect(usageOf(first)).toMatchObject({ model: 'fake', costUsd: 0.012 })
    expect(ports.job(jobIdOf(first))?.result).toMatchObject({ status: 'done', costUsd: 0.012 })

    const again = await run(app)
    expect(fake.calls).toHaveLength(1)
    expect(usageOf(again)).toEqual({ type: 'usage', model: 'fake', tokensIn: 0, tokensOut: 0, costUsd: 0 })
    const job = ports.job(jobIdOf(again))
    expect(job).toMatchObject({ status: 'done', model: 'fake', inputRef: { input: 'file', fileId: 'f-pdf', fileHash: HASH } })
    expect(job?.result).toMatchObject({ status: 'done', model: 'fake', tokensIn: 0, tokensOut: 0, costUsd: 0 })

    const batch = doneBatch(again)
    expect(checkBatch(sampleBoard, batch).ok).toBe(true)
    expect(nodesOf(batch)).toEqual(nodesOf(doneBatch(first)))
  })

  it('serves the same bytes uploaded as another file, grounded in that file', async () => {
    const { ports, fake } = setup()
    ports.addFile({ id: 'f-copy', name: 'copy.pdf', mimeType: MIME.pdf, bytes: PDF, readers: [OWNER] })
    const app = appFor(ports, fake)
    await run(app)
    const nodes = nodesOf(doneBatch(await run(app, { kind: 'file', fileId: 'f-copy' })))
    expect(fake.calls).toHaveLength(1)
    for (const n of nodes) expect(n.sources).toEqual([{ fileId: 'f-copy', kind: 'file' }])
  })

  it('misses for another model', async () => {
    const { ports, fake } = setup()
    await run(appFor(ports, fake))
    const other = new FakeModelAdapter({ model: 'fake-2' })
    const evs = await run(appFor(ports, other))
    expect(other.calls).toHaveLength(1)
    expect(usageOf(evs)).toMatchObject({ model: 'fake-2' })
    expect(usageOf(evs)).not.toMatchObject({ tokensIn: 0 })
  })

  it('misses for an outline made with another prompt or extractor version', async () => {
    const { ports, fake } = setup()
    // The current shape, so only the version keeps it from being served.
    const stale = { boxes: [{ key: 'g', name: 'Stale', nodes: [{ key: 'k', title: 'Stale node' }] }] }
    for (const promptVersion of [`outline-0+${EXTRACTOR_VERSION}+${MATERIAL_MAX_CHARS}`, `${OUTLINE_PROMPT_VERSION}+extract-0+${MATERIAL_MAX_CHARS}`]) {
      await ports.outlineCache.put({ ...outlineCacheKey(HASH, 'fake'), promptVersion }, stale)
    }
    const evs = await run(appFor(ports, fake))
    expect(fake.calls).toHaveLength(1)
    expect(nodesOf(doneBatch(evs)).map((n) => n.title)).not.toContain('Stale node')
  })

  it('ignores a cache entry that fails the schema, and stores the fresh outline', async () => {
    const { ports, fake } = setup()
    const key = outlineCacheKey(HASH, 'fake')
    await ports.outlineCache.put(key, { clusters: [{ title: 'Old shape' }] })
    const put = vi.spyOn(ports.outlineCache, 'put')
    const logError = vi.fn()

    const evs = await run(appFor(ports, fake, logError))
    expect(evs[evs.length - 1].type).toBe('done')
    expect(fake.calls).toHaveLength(1)
    expect(logError).toHaveBeenCalledWith('outline cache entry does not match the schema', expect.anything())
    expect(put).toHaveBeenCalledWith(key, { boxes: [expect.objectContaining({ nodes: expect.any(Array) })] })
  })

  it('treats a cache that fails to read or write as a miss, never a failed job', async () => {
    const { ports, fake } = setup()
    vi.spyOn(ports.outlineCache, 'get').mockRejectedValue(new Error('db down'))
    vi.spyOn(ports.outlineCache, 'put').mockRejectedValue(new Error('db down'))
    const logError = vi.fn()
    const evs = await run(appFor(ports, fake, logError))
    expect(evs[evs.length - 1].type).toBe('done')
    expect(fake.calls).toHaveLength(1)
    expect(logError.mock.calls.map((c) => c[0])).toEqual(['outline cache read failed', 'outline cache write failed'])
  })

  it('stores nothing when the model output fails the schema', async () => {
    const { ports } = setup()
    const broken = new FakeModelAdapter({ script: () => ({ nodes: 'not a list' }) })
    const evs = await run(appFor(ports, broken))
    expect(evs[evs.length - 1]).toMatchObject({ type: 'error', code: 'invalid_output' })
    expect(await ports.outlineCache.get(outlineCacheKey(HASH, 'fake'))).toBeNull()
  })

  it('never caches a topic or pasted text', async () => {
    const { ports, fake } = setup()
    const put = vi.spyOn(ports.outlineCache, 'put')
    const app = appFor(ports, fake)
    for (const input of [{ kind: 'topic', topic: 'Cells' }, { kind: 'text', text: 'Cells make energy.' }]) {
      await run(app, input)
      await run(app, input)
    }
    expect(fake.calls).toHaveLength(4)
    expect(put).not.toHaveBeenCalled()
  })

  it('keeps no outline from a read the time limit cut short, so the next read can get further', async () => {
    const { ports, fake } = setup()
    // Each look at the clock moves it 20 s, so only page 1 starts within the 30 s limit.
    let t = Date.parse('2026-12-03T08:00:00Z')
    const evs = await run(appFor(ports, fake, () => {}, () => new Date((t += 20_000))))
    expect(evs).toContainEqual({ type: 'warning', message: 'cells.pdf took too long to read in full, so this map covers page 1 of 2.' })
    expect(evs[evs.length - 1].type).toBe('done')
    expect(await ports.outlineCache.get(outlineCacheKey(HASH, 'fake'))).toBeNull()

    await run(appFor(ports, fake))
    expect(fake.calls).toHaveLength(2)
    expect(await ports.outlineCache.get(outlineCacheKey(HASH, 'fake'))).not.toBeNull()
  })
})
