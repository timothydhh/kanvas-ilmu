import { describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AiStreamEvent } from '../../../src/shared/ai'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { checkBatch, validateBatch, type Op, type OpBatch } from '../../../src/shared/ops'
import { MAX_IMPORT_NODES } from './draft'
import { FakeModelAdapter, type FakeScript } from './fakeModel'
import { MemoryAiPorts } from './memoryPorts'
import { ModelError, type ModelAdapter, type ModelMessage, type ModelResult, type StructuredRequest } from './model'
import { createAiRoutes, type AiEnv } from './routes'
import { streamJob, prepareJob } from './runJob'

const OWNER = 'u-owner'

function setup<M extends ModelAdapter = FakeModelAdapter>(model: M = new FakeModelAdapter() as ModelAdapter as M, logError = vi.fn()) {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: sampleBoard, version: 2, members: { [OWNER]: 'owner', 'u-viewer': 'viewer' } })
  let n = 0
  const newId = (prefix: string) => `${prefix}-${++n}`
  const app = new Hono<AiEnv>()
  app.use('*', async (c, next) => {
    c.set('user', { id: c.req.header('x-test-user') ?? OWNER })
    await next()
  })
  app.route('/ai', createAiRoutes(ports, { model, newId, now: () => new Date('2026-12-03T08:00:00Z'), logError }))
  return { ports, model, app, newId, logError }
}

function post(app: Hono<AiEnv>, body: unknown, user?: string) {
  return app.request('/ai/jobs', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(user ? { 'x-test-user': user } : {}) },
  })
}

async function events(res: Response): Promise<AiStreamEvent[]> {
  return (await res.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as AiStreamEvent)
}

const streamedOps = (evs: AiStreamEvent[]) => evs.flatMap((e) => (e.type === 'ops' ? e.ops : []))
const last = (evs: AiStreamEvent[]) => evs[evs.length - 1]
const doneBatch = (evs: AiStreamEvent[]): OpBatch => {
  const end = last(evs)
  if (end.type !== 'done' || !end.batch) throw new Error(`stream ended with ${JSON.stringify(end)}`)
  return end.batch
}
const jobIdOf = (evs: AiStreamEvent[]) => (evs[0].type === 'job' ? evs[0].jobId : '')

const topicJob = { kind: 'generate_map', boardId: 'b1', baseVersion: 2, input: { kind: 'topic', topic: 'Photosynthesis' } }

describe('POST /ai/jobs: generate_map', () => {
  it('streams a valid proposal as NDJSON and records the job', async () => {
    const { app, ports, model } = setup()
    const res = await post(app, topicJob)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/x-ndjson')

    const evs = await events(res)
    expect(evs[0]).toMatchObject({ type: 'job', kind: 'generate_map' })
    expect(evs.filter((e) => e.type === 'progress').map((e) => e.type === 'progress' && e.stage)).toEqual(['ingest', 'outline', 'connect', 'validate', 'layout'])
    const batch = doneBatch(evs)
    expect(batch).toMatchObject({ boardId: 'b1', state: 'proposed', baseVersion: 2, author: { type: 'ai', id: jobIdOf(evs) } })
    expect(streamedOps(evs)).toEqual(batch.ops)
    expect(checkBatch(sampleBoard, batch).ok).toBe(true)
    expect(evs.find((e) => e.type === 'usage')).toMatchObject({ model: 'fake' })

    expect(model.calls).toHaveLength(1)
    expect(model.calls[0]).toMatchObject({ task: 'outline', messages: [{ role: 'user', content: 'Topic: Photosynthesis' }] })
    expect(ports.job(jobIdOf(evs))).toMatchObject({ status: 'done', kind: 'generate_map', boardId: 'b1', inputRef: { input: 'topic' }, result: { model: 'fake' } })
  })

  it('places the new box to the right of the existing map', async () => {
    const { app } = setup()
    const box = doneBatch(await events(await post(app, topicJob))).ops.find((o) => o.op === 'add_cluster')
    expect(box).toMatchObject({ x: 2000, y: 0 })
  })

  it('puts nodes in an existing box when asked, without new boxes', async () => {
    const { app } = setup()
    const ops = doneBatch(await events(await post(app, { ...topicJob, targetClusterId: 'c2' }))).ops
    expect(ops.some((o) => o.op === 'add_cluster')).toBe(false)
    expect(ops.filter((o) => o.op === 'add_node').every((o) => o.op === 'add_node' && o.clusterId === 'c2')).toBe(true)
  })

  it('reads a text file the caller can see', async () => {
    const { app, ports, model } = setup()
    ports.addFile({ id: 'f1', name: 'notes.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode('Cells make energy.'), readers: [OWNER] })
    const evs = await events(await post(app, { ...topicJob, input: { kind: 'file', fileId: 'f1' } }))
    expect(last(evs).type).toBe('done')
    expect(model.calls[0].messages[0].content).toBe('Material:\nCells make energy.')
  })

  it("says a PDF can't be read yet instead of guessing", async () => {
    const { app, ports } = setup()
    ports.addFile({ id: 'f2', name: 'lecture.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([1]), readers: [OWNER] })
    const evs = await events(await post(app, { ...topicJob, input: { kind: 'file', fileId: 'f2' } }))
    expect(last(evs)).toMatchObject({ type: 'error', code: 'input_unreadable', retryable: false })
    expect(ports.job(jobIdOf(evs))).toMatchObject({ status: 'error', result: { errorCode: 'input_unreadable' } })
  })

  it('warns when the board moved on and bases the proposal on the latest version', async () => {
    const { app } = setup()
    const evs = await events(await post(app, { ...topicJob, baseVersion: 1 }))
    expect(evs.some((e) => e.type === 'warning' && /board changed/.test(e.message))).toBe(true)
    expect(doneBatch(evs).baseVersion).toBe(2)
  })
})

describe('POST /ai/jobs: expand_node and import_markdown', () => {
  it('expands a node with nodes linked back to it', async () => {
    const { app } = setup()
    const ops = doneBatch(await events(await post(app, { kind: 'expand_node', boardId: 'b1', baseVersion: 2, nodeId: 'a', mode: 'deeper' }))).ops
    const nodes = ops.filter((o): o is Extract<Op, { op: 'add_node' }> => o.op === 'add_node')
    expect(nodes.map((n) => [n.title, n.clusterId])).toEqual([['Detail: Node a', 'c1'], ['Why Node a matters', 'c1']])
    expect(ops.filter((o) => o.op === 'add_edge')).toEqual(nodes.map((n) => expect.objectContaining({ from: n.id, to: 'a', label: 'part of' })))
  })

  it('links an analogy with a custom label', async () => {
    const { app } = setup()
    const ops = doneBatch(await events(await post(app, { kind: 'expand_node', boardId: 'b1', baseVersion: 2, nodeId: 'b', mode: 'analogy' }))).ops
    expect(ops.find((o) => o.op === 'add_edge')).toMatchObject({ to: 'b', label: 'custom', customLabel: 'analogy' })
  })

  it('imports Markdown without calling the model', async () => {
    const { app, model } = setup()
    const evs = await events(await post(app, { kind: 'import_markdown', boardId: 'b1', baseVersion: 2, markdown: '# Cells\n- Nucleus\n- Membrane\n\n# Energy\n1. ATP' }))
    const ops = doneBatch(evs).ops
    expect(ops.filter((o) => o.op === 'add_cluster').map((o) => o.op === 'add_cluster' && o.name)).toEqual(['Cells', 'Energy'])
    expect(ops.filter((o) => o.op === 'add_node')).toHaveLength(3)
    expect(model.calls).toHaveLength(0)
    expect(evs.some((e) => e.type === 'usage')).toBe(false)
  })

  it('reports Markdown with nothing to import', async () => {
    const { app } = setup()
    const evs = await events(await post(app, { kind: 'import_markdown', boardId: 'b1', baseVersion: 2, markdown: 'just a sentence' }))
    expect(last(evs)).toMatchObject({ type: 'error', code: 'input_unreadable' })
  })
})

describe('POST /ai/jobs: import_markdown edge cases', () => {
  const importJob = (markdown: string) => ({ kind: 'import_markdown', boardId: 'b1', baseVersion: 2, markdown })
  const deep = ['# Deep', ...[1, 2, 3, 4, 5, 6].map((i) => `${'  '.repeat(i - 1)}- Level ${i}`)].join('\n')
  const long = Array.from({ length: 4000 }, (_, i) => (i % 40 === 0 ? `# Part ${i / 40 + 1}` : `${i % 3 ? '  ' : ''}- Point ${i} ${'lorem ipsum '.repeat(3)}`))
    .join('\n')
    .slice(0, 199_000)
  const W = 210
  const H = 92

  /** Cards sit inside their new box, no two cards or boxes overlap, and new boxes stay clear of the existing map. */
  function expectTidy(ops: Op[]) {
    type Rect = { x: number; y: number; w: number; h: number }
    const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
    const boxes = new Map(ops.flatMap((o) => (o.op === 'add_cluster' ? [[o.id, o] as const] : [])))
    const cards = ops.flatMap((o) => (o.op === 'add_node' ? [{ ...o, w: W, h: H }] : []))
    const rects: Rect[] = [...boxes.values(), ...sampleBoard.clusters]
    rects.forEach((a, i) => rects.slice(i + 1).forEach((b) => expect(overlap(a, b)).toBe(false)))
    cards.forEach((a, i) => cards.slice(i + 1).forEach((b) => expect(overlap(a, b)).toBe(false)))
    for (const c of cards) {
      const box = boxes.get(c.clusterId!)!
      expect(c.x >= box.x && c.y >= box.y && c.x + W <= box.x + box.w && c.y + H <= box.y + box.h).toBe(true)
    }
  }

  it.each([
    ['bullets with no headings', '- One\n- Two\n  - Two point one', ['Imported']],
    ['deep nesting', deep, ['Deep']],
    ['headings with no bullets under them', '# Course\n## Week 1\n- Intro\n## Week 2\n## Week 3\n- Review', ['Week 1', 'Week 3']],
    ['duplicate heading names', '# Notes\n- Cells\n# Notes\n- Cells', ['Notes', 'Notes']],
    ['input near the size limit', long, ['Part 1', 'Part 2', 'Part 3']],
  ])('turns %s into a valid proposal without the model', async (_, markdown, boxNames) => {
    const { app, model, ports } = setup()
    const evs = await events(await post(app, importJob(markdown)))
    const batch = doneBatch(evs)
    expect(batch.state).toBe('proposed')
    expect(validateBatch(sampleBoard, batch)).toEqual([])
    expect(checkBatch(sampleBoard, batch).ok).toBe(true)
    expect(batch.ops.flatMap((o) => (o.op === 'add_cluster' ? [o.name] : []))).toEqual(boxNames)
    expectTidy(batch.ops)

    expect(model.calls).toHaveLength(0)
    expect(evs.some((e) => e.type === 'usage')).toBe(false)
    // A proposal only: the stored board is untouched until the user accepts.
    expect(await ports.boards.get({ id: OWNER }, 'b1')).toMatchObject({ version: 2, snapshot: sampleBoard })
  })

  it('links nested bullets and keeps levels past the third in the node body', async () => {
    const { app } = setup()
    const ops = doneBatch(await events(await post(app, importJob(deep)))).ops
    const nodes = ops.filter((o): o is Extract<Op, { op: 'add_node' }> => o.op === 'add_node')
    expect(nodes.map((n) => n.title)).toEqual(['Level 1', 'Level 2', 'Level 3'])
    expect(nodes[2].data).toEqual({ content: '- Level 4\n  - Level 5\n    - Level 6' })
    expect(ops.filter((o) => o.op === 'add_edge')).toEqual([
      expect.objectContaining({ from: nodes[1].id, to: nodes[0].id, label: 'part of' }),
      expect.objectContaining({ from: nodes[2].id, to: nodes[1].id, label: 'part of' }),
    ])
  })

  it('warns when a long outline is cut at the node limit', async () => {
    const { app } = setup()
    const evs = await events(await post(app, importJob(long)))
    expect(long.length).toBeGreaterThan(190_000)
    expect(doneBatch(evs).ops.filter((o) => o.op === 'add_node')).toHaveLength(MAX_IMPORT_NODES)
    expect(evs.some((e) => e.type === 'warning' && e.message.includes(`stops at ${MAX_IMPORT_NODES} nodes`))).toBe(true)
  })

  it('gives the same proposal for the same Markdown', async () => {
    const first = doneBatch(await events(await post(setup().app, importJob(deep))))
    const second = doneBatch(await events(await post(setup().app, importJob(deep))))
    expect(second.ops).toEqual(first.ops)
  })

  it('rejects empty Markdown before the stream and reports whitespace or prose as nothing to import', async () => {
    const { app, model } = setup()
    expect((await post(app, importJob(''))).status).toBe(400)
    for (const markdown of ['  \n\t\n', 'A paragraph of notes.\n\nAnother one.', '# Only\n## Headings']) {
      const evs = await events(await post(app, importJob(markdown)))
      expect(last(evs)).toMatchObject({ type: 'error', code: 'input_unreadable', retryable: false })
      expect(streamedOps(evs)).toEqual([])
    }
    expect(model.calls).toHaveLength(0)
  })
})

describe('POST /ai/jobs: errors before the stream', () => {
  it('rejects a malformed request with a C-2 ApiError and never calls the model', async () => {
    const { app, model } = setup()
    const missing = await post(app, { kind: 'generate_map', boardId: 'b1', baseVersion: 2 })
    expect(missing.status).toBe(400)
    expect(await missing.json()).toMatchObject({ kind: 'api_error', code: 'invalid_input', retryable: false })
    expect((await post(app, { ...topicJob, extra: true })).status).toBe(400)
    expect((await post(app, { ...topicJob, kind: 'quiz' })).status).toBe(400)
    expect((await post(app, '{not json')).status).toBe(400)
    expect(model.calls).toHaveLength(0)
  })

  it('answers 404 for boards the caller cannot see and 403 for a viewer', async () => {
    const { app } = setup()
    expect((await post(app, { ...topicJob, boardId: 'nope' })).status).toBe(404)
    expect((await post(app, topicJob, 'u-stranger')).status).toBe(404)
    const viewer = await post(app, topicJob, 'u-viewer')
    expect(viewer.status).toBe(403)
    expect(await viewer.json()).toMatchObject({ code: 'forbidden' })
  })

  it('rejects a baseVersion ahead of the board, an unknown node, and an unknown box', async () => {
    const { app } = setup()
    expect((await post(app, { ...topicJob, baseVersion: 9 })).status).toBe(400)
    expect((await post(app, { kind: 'expand_node', boardId: 'b1', baseVersion: 2, nodeId: 'zz', mode: 'example' })).status).toBe(400)
    expect((await post(app, { ...topicJob, targetClusterId: 'zz' })).status).toBe(400)
  })

  it('accepts a well-formed chat job at the schema but refuses it until Friend lands', async () => {
    const { app, model } = setup()
    const chat = { kind: 'chat', boardId: 'b1', baseVersion: 2, conversationId: null, message: 'What is ATP?' }
    const res = await post(app, chat)
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'invalid_input', message: 'chat jobs are not supported yet' })
    expect((await post(app, { ...chat, message: '  ' })).status).toBe(400)
    expect((await post(app, { ...chat, conversationId: undefined })).status).toBe(400)
    expect(model.calls).toHaveLength(0)
  })
})

describe('POST /ai/jobs: errors during the stream', () => {
  const failing = (script: FakeScript) => setup(new FakeModelAdapter({ script }))

  it('turns a provider failure into a retryable provider_error and sends no ops', async () => {
    const { app, ports, model } = failing(() => {
      throw new ModelError('provider_error', 'The model provider is overloaded.')
    })
    const evs = await events(await post(app, topicJob))
    expect(last(evs)).toEqual({ type: 'error', code: 'provider_error', message: 'The model provider is overloaded.', retryable: true })
    expect(streamedOps(evs)).toEqual([])
    // The client decides whether to try again; the server retries only output it could not use.
    expect(model.calls).toHaveLength(1)
    expect(ports.job(jobIdOf(evs))).toMatchObject({ status: 'error', result: { errorCode: 'provider_error' } })
  })

  it('breaks a prerequisite cycle and warns, instead of failing checkBatch', async () => {
    const { app, model } = failing(() => ({
      groups: [],
      nodes: [{ key: 'a', title: 'Limits' }, { key: 'b', title: 'Derivatives' }],
      edges: [{ from: 'a', to: 'b', label: 'prerequisite of' }, { from: 'b', to: 'a', label: 'prerequisite of' }],
    }))
    const evs = await events(await post(app, topicJob))
    const batch = doneBatch(evs)
    expect(checkBatch(sampleBoard, batch).ok).toBe(true)
    expect(batch.ops.filter((o) => o.op === 'add_edge')).toHaveLength(1)
    expect(evs.some((e) => e.type === 'warning' && e.message.includes('loop'))).toBe(true)
    expect(model.calls).toHaveLength(1)
  })

  it('refuses output that does not match the schema, after one retry', async () => {
    const { app, model, ports } = failing(() => ({ nodes: 'not a list' }))
    const evs = await events(await post(app, topicJob))
    expect(last(evs)).toMatchObject({ type: 'error', code: 'invalid_output', retryable: true })
    expect(streamedOps(evs)).toEqual([])
    expect(model.calls).toHaveLength(2)
    expect(ports.job(jobIdOf(evs))?.status).toBe('error')
  })

  it('hides unexpected errors behind a retryable internal error', async () => {
    const logError = vi.fn()
    const { app } = setup(new FakeModelAdapter({ script: () => { throw new Error('db password is hunter2') } }), logError)
    const evs = await events(await post(app, topicJob))
    expect(last(evs)).toMatchObject({ type: 'error', code: 'internal', retryable: true })
    expect(JSON.stringify(evs)).not.toContain('hunter2')
    expect(logError).toHaveBeenCalledOnce()
  })
})

/** Answers call n with `answers[n]` (a function is called, and may throw). Each call costs 100 tokens in, 10 out and $0.01. */
class ScriptedModel implements ModelAdapter {
  readonly provider = null
  readonly model = 'scripted'
  readonly calls: { system: string; messages: ModelMessage[] }[] = []
  constructor(private readonly answers: unknown[]) {}

  async generate<T>(request: StructuredRequest<T>): Promise<ModelResult<T>> {
    this.calls.push({ system: request.system, messages: request.messages })
    const usage = { model: this.model, tokensIn: 100, tokensOut: 10, costUsd: 0.01 }
    const answer = this.answers[this.calls.length - 1]
    const raw = typeof answer === 'function' ? answer() : answer
    const parsed = request.schema.safeParse(raw)
    if (!parsed.success) throw new ModelError('invalid_output', 'nodes: expected an array', false, usage)
    return { output: parsed.data, usage }
  }
}

describe('retrying output that cannot be used', () => {
  const good = { groups: [{ key: 'g', name: 'Optics' }], nodes: [{ key: 'k1', title: 'Refraction', group: 'g' }, { key: 'k2', title: 'Lenses', group: 'g', parent: 'k1' }], edges: [] }
  const offSchema = { nodes: 'not a list' }

  it('asks once more with the problems listed, then streams the good answer with both calls in the usage', async () => {
    const model = new ScriptedModel([offSchema, good])
    const { app, ports } = setup(model)
    const evs = await events(await post(app, topicJob))
    const batch = doneBatch(evs)
    expect(checkBatch(sampleBoard, batch).ok).toBe(true)
    expect(batch.ops.find((o) => o.op === 'add_edge')).toMatchObject({ label: 'part of' })

    expect(model.calls).toHaveLength(2)
    // Same turns; the problems go in the system prompt because user turns are data.
    expect(model.calls[1].messages).toEqual(model.calls[0].messages)
    expect(model.calls[1].system).toBe(`${model.calls[0].system}\n\nYour last answer could not be used:\n- nodes: expected an array\nAnswer again in the same format, without these problems.`)
    expect(evs.find((e) => e.type === 'usage')).toEqual({ type: 'usage', model: 'scripted', tokensIn: 200, tokensOut: 20, costUsd: 0.02 })
    expect(evs.some((e) => e.type === 'warning' && e.message.includes('asked once more'))).toBe(true)
    expect(ports.job(jobIdOf(evs))).toMatchObject({ status: 'done', result: { tokensIn: 200, tokensOut: 20, costUsd: 0.02 } })
  })

  it('gives up with invalid_output after the second bad answer, and records what both calls cost', async () => {
    const model = new ScriptedModel([offSchema, offSchema, good])
    const { app, ports } = setup(model)
    const evs = await events(await post(app, topicJob))
    expect(last(evs)).toMatchObject({ type: 'error', code: 'invalid_output', retryable: true, message: expect.stringContaining('even after one retry') })
    expect(streamedOps(evs)).toEqual([])
    expect(model.calls).toHaveLength(2)
    expect(ports.job(jobIdOf(evs))).toMatchObject({ status: 'error', result: { errorCode: 'invalid_output', tokensIn: 200, tokensOut: 20, costUsd: 0.02 } })
  })

  it('retries a draft with nothing new left after cleaning, such as only cards already in the box', async () => {
    const repeats = { groups: [], nodes: [{ key: 'k1', title: 'Node c' }], edges: [] }
    const model = new ScriptedModel([repeats, good])
    const { app } = setup(model)
    const ops = doneBatch(await events(await post(app, { ...topicJob, targetClusterId: 'c2' }))).ops
    expect(ops.filter((o) => o.op === 'add_node').map((o) => o.op === 'add_node' && o.title)).toEqual(['Refraction', 'Lenses'])
    expect(model.calls[1].system).toContain('No new nodes were left after cleaning.')
  })

  it('retries an expand answer that misses the schema', async () => {
    const model = new ScriptedModel([offSchema, { nodes: [{ key: 'x1', title: 'Snell law' }] }])
    const { app } = setup(model)
    const evs = await events(await post(app, { kind: 'expand_node', boardId: 'b1', baseVersion: 2, nodeId: 'a', mode: 'deeper' }))
    expect(doneBatch(evs).ops.filter((o) => o.op === 'add_node')).toHaveLength(1)
    expect(evs.find((e) => e.type === 'usage')).toMatchObject({ tokensIn: 200 })
  })

  it('reports the cost of an off-schema answer from the fake, so retries are counted', async () => {
    const fake = new FakeModelAdapter({ script: () => offSchema })
    const call = fake.generate({ task: 'outline', system: 's', messages: [{ role: 'user', content: 'Topic: x' }], schema: z.object({ nodes: z.array(z.string()) }) })
    await expect(call).rejects.toMatchObject({ code: 'invalid_output', usage: { model: 'fake', tokensIn: expect.any(Number) } })
  })
})

describe('cancelling', () => {
  it('ends with a cancelled error when the signal aborts mid-call', async () => {
    const { ports, newId } = setup()
    const model = new FakeModelAdapter({ delayMs: 5_000 })
    const controller = new AbortController()
    const job = await prepareJob({ id: OWNER }, { kind: 'generate_map', boardId: 'b1', baseVersion: 2, input: { kind: 'topic', topic: 'Optics' } }, ports)
    const gen = streamJob(job, controller.signal, { ports, model, newId })
    const first = await gen.next()
    expect(first.value).toMatchObject({ type: 'job' })
    const rest: AiStreamEvent[] = []
    const reading = (async () => {
      for await (const e of gen) rest.push(e)
    })()
    controller.abort()
    await reading
    expect(last(rest)).toEqual({ type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false })
    expect(ports.job(first.value && first.value.type === 'job' ? first.value.jobId : '')).toMatchObject({ status: 'cancelled', result: { errorCode: 'cancelled' } })
  })

  it('ends with a cancelled error when the signal aborts during the retry', async () => {
    const { ports, newId } = setup()
    const controller = new AbortController()
    const model = new ScriptedModel([
      { nodes: 'not a list' },
      () => {
        controller.abort()
        throw controller.signal.reason
      },
    ])
    const job = await prepareJob({ id: OWNER }, { kind: 'generate_map', boardId: 'b1', baseVersion: 2, input: { kind: 'topic', topic: 'Optics' } }, ports)
    const evs: AiStreamEvent[] = []
    for await (const e of streamJob(job, controller.signal, { ports, model, newId })) evs.push(e)
    expect(model.calls).toHaveLength(2)
    expect(last(evs)).toEqual({ type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false })
    expect(ports.job(jobIdOf(evs))).toMatchObject({ status: 'cancelled', result: { tokensIn: 100 } })
  })

  it('records the job as cancelled when the client goes away', async () => {
    const { app, ports } = setup(new FakeModelAdapter({ delayMs: 5_000 }))
    const res = await post(app, topicJob)
    const reader = res.body!.getReader()
    const { value } = await reader.read()
    const job = JSON.parse(new TextDecoder().decode(value).split('\n')[0]) as AiStreamEvent
    if (job.type !== 'job') throw new Error('expected the job event first')
    await reader.cancel()
    await vi.waitFor(() => expect(ports.job(job.jobId)?.status).toBe('cancelled'))
  })
})
