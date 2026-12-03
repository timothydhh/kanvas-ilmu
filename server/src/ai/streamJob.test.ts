import { describe, expect, it } from 'vitest'
import type { AiJobRequest, AiStreamEvent } from '../../../src/shared/ai'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { checkBatch, OP_SCHEMA_VERSION, type Op, type OpBatch } from '../../../src/shared/ops'
import { makePdf, MIME } from './extract/testFiles'
import { defaultScript, FakeModelAdapter } from './fakeModel'
import { MemoryAiPorts } from './memoryPorts'
import { ModelError, type ModelAdapter, type StreamEnd } from './model'
import { fileHashOf, outlineCacheKey } from './outline'
import { prepareJob, streamJob } from './runJob'

// C1.5 in the job runner: a map goes out box by box while the model writes it, and every ops event leaves a valid proposal.

const OWNER = 'u-owner'
const PDF = makePdf([['Cells make energy.'], ['Mitochondria hold the enzymes.']])
type MapInput = Extract<AiJobRequest, { kind: 'generate_map' }>['input']

const proposal = (ops: Op[]): OpBatch => ({
  batchId: 'b',
  schemaVersion: OP_SCHEMA_VERSION,
  boardId: 'b1',
  author: { type: 'ai', id: 'j' },
  ops,
  state: 'proposed',
  baseVersion: 2,
  createdAt: '2026-12-03T00:00:00Z',
})

function boardPorts() {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: sampleBoard, version: 2, members: { [OWNER]: 'owner' } })
  ports.addFile({ id: 'f-pdf', name: 'cells.pdf', mimeType: MIME.pdf, bytes: PDF, readers: [OWNER] })
  return ports
}

/** Runs a map job to its end, checking the proposal after every ops event. */
async function run(
  model: ModelAdapter,
  o: { input?: MapInput; ports?: MemoryAiPorts; baseVersion?: number; chunkSize?: number; signal?: AbortSignal; onEvent?: (e: AiStreamEvent) => void } = {},
) {
  const ports = o.ports ?? boardPorts()
  let n = 0
  const request: AiJobRequest = { kind: 'generate_map', boardId: 'b1', baseVersion: o.baseVersion ?? 2, input: o.input ?? { kind: 'topic', topic: 'Cells' } }
  const job = await prepareJob({ id: OWNER }, request, ports)
  const evs: AiStreamEvent[] = []
  const sent: Op[] = []
  // A large chunk size unless one is given (undefined means the runner's default), so each box is one ops event.
  const chunkSize = 'chunkSize' in o ? o.chunkSize : 100
  for await (const e of streamJob(job, o.signal, { ports, model, newId: (p) => `${p}-${++n}`, chunkSize, logError: () => {} })) {
    o.onEvent?.(e)
    evs.push(e)
    if (e.type !== 'ops') continue
    sent.push(...e.ops)
    expect(checkBatch(sampleBoard, proposal(sent)).errors).toEqual([])
  }
  return { evs, sent, ports }
}

const opsEvents = (evs: AiStreamEvent[]) => evs.flatMap((e) => (e.type === 'ops' ? [e.ops] : []))
const titles = (ops: Op[]) => ops.flatMap((o) => (o.op === 'add_node' ? [o.title] : []))

/** The fake's two-box map, given for the outline task. */
const twoBoxes = (chunkChars = 16) => new FakeModelAdapter({ script: (call) => defaultScript({ ...call, task: 'outline_boxes' }), chunkChars })

/** A model that streams `text` as given, then ends with `end`, or throws `fail` after the text. Counts its calls. */
function textModel(text: string[], o: { end?: Partial<StreamEnd>; fail?: Error } = {}) {
  const model = {
    provider: null,
    model: 'stub',
    calls: 0,
    generate: () => Promise.reject(new Error('not used')),
    async *streamJson(): AsyncGenerator<string, StreamEnd, void> {
      model.calls++
      for (const piece of text) yield piece
      if (o.fail) throw o.fail
      return { usage: { model: 'stub', tokensIn: 10, tokensOut: 5 }, complete: true, ...o.end }
    },
  }
  return model
}

const FIRST_BOX = '{"boxes":[{"key":"a","name":"Energy","nodes":[{"key":"k1","title":"Respiration"},{"key":"k2","title":"ATP","parent":"k1"}]},'

describe('streamJob: a map streamed box by box (C1.5)', () => {
  it('sends the first box before the model has finished writing the map', async () => {
    const fake = twoBoxes(8)
    let written = 0
    const counting: ModelAdapter = {
      provider: null,
      model: 'fake',
      generate: (r) => fake.generate(r),
      async *streamJson(r) {
        const gen = fake.streamJson(r)
        for (;;) {
          const next = await gen.next()
          if (next.done) return next.value
          written++
          yield next.value
        }
      },
    }
    let atFirstOps = -1
    const { evs } = await run(counting, { onEvent: (e) => void (e.type === 'ops' && atFirstOps < 0 && (atFirstOps = written)) })
    expect(atFirstOps).toBeGreaterThan(0)
    expect(atFirstOps).toBeLessThan(written)
    expect(opsEvents(evs).map((ops) => ops.filter((o) => o.op === 'add_cluster').length)).toEqual([1, 1])
  })

  it('sends early warnings, then the boxes while outlining, the last stages, the warnings found on the way, usage and done', async () => {
    const map = {
      boxes: [
        { key: 'a', name: 'Calculus', nodes: [{ key: 'k1', title: 'Limits' }, { key: 'k2', title: 'Derivatives', links: [{ to: 'k3', label: 'prerequisite of' }] }] },
        { key: 'b', name: 'More', nodes: [{ key: 'k3', title: 'Integrals' }, { key: 'k4', title: 'limits' }] },
      ],
    }
    const { evs, sent } = await run(new FakeModelAdapter({ script: () => map }), { baseVersion: 1 })
    const kinds = evs.map((e) => (e.type === 'progress' ? `progress ${e.stage}` : e.type === 'warning' ? `warning ${e.message}` : e.type))
    expect(kinds).toEqual([
      'job',
      'progress ingest',
      'warning The board changed since you asked; this proposal is based on the latest version.',
      'progress outline',
      'ops',
      'ops',
      'progress connect',
      'progress validate',
      'progress layout',
      'warning Removed 1 duplicate node.',
      'usage',
      'done',
    ])
    const done = evs[evs.length - 1]
    expect(done.type === 'done' && done.batch?.ops).toEqual(sent)
    // The link to a node in a later box goes out with that box.
    expect(opsEvents(evs)[1].map((o) => o.op)).toEqual(['add_cluster', 'add_node', 'add_edge'])
  })

  it('keeps the boxes already sent when the provider fails mid-map, charges what it used, and does not ask again', async () => {
    const used = { model: 'stub', tokensIn: 900, tokensOut: 40, costUsd: 0.004 }
    const model = textModel([FIRST_BOX], { fail: new ModelError('provider_error', 'The model provider is overloaded.', true, used) })
    const { evs, sent, ports } = await run(model)
    expect(titles(sent)).toEqual(['Respiration', 'ATP'])
    expect(evs.slice(-2)).toEqual([
      { type: 'usage', ...used },
      { type: 'error', code: 'provider_error', message: 'The model provider is overloaded.', retryable: true },
    ])
    expect(model.calls).toBe(1)
    const jobId = evs[0].type === 'job' ? evs[0].jobId : ''
    expect(ports.job(jobId)).toMatchObject({ status: 'error', result: { errorCode: 'provider_error', tokensIn: 900, tokensOut: 40, costUsd: 0.004 } })
  })

  it('stops after the boxes already sent when the student cancels, and records what the stream used', async () => {
    const controller = new AbortController()
    const model = new FakeModelAdapter({ script: (call) => defaultScript({ ...call, task: 'outline_boxes' }), chunkChars: 16, chunkDelayMs: 2 })
    const { evs, sent, ports } = await run(model, { signal: controller.signal, onEvent: (e) => e.type === 'ops' && controller.abort() })
    expect(opsEvents(evs)).toHaveLength(1)
    expect(titles(sent)).toHaveLength(3)
    expect(evs[evs.length - 1]).toEqual({ type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false })
    const jobId = evs[0].type === 'job' ? evs[0].jobId : ''
    expect(ports.job(jobId)).toMatchObject({ status: 'cancelled', result: { tokensIn: expect.any(Number), tokensOut: expect.any(Number) } })
    expect((ports.job(jobId)?.result?.tokensOut ?? 0) > 0).toBe(true)
  })

  it('keeps every prefix valid with the default chunk size, which splits a box across events', async () => {
    const { evs, sent } = await run(new FakeModelAdapter(), { chunkSize: undefined })
    expect(opsEvents(evs).length).toBeGreaterThan(1)
    expect(opsEvents(evs).every((ops) => ops.length <= 6)).toBe(true)
    expect(titles(sent)).toHaveLength(5)
  })

  it('never retries output it could not read once a box has gone out, so no box is sent twice', async () => {
    const model = textModel([FIRST_BOX], { fail: new ModelError('invalid_output', 'The model output does not match the schema.') })
    const { evs, sent } = await run(model)
    expect(titles(sent)).toEqual(['Respiration', 'ATP'])
    expect(evs[evs.length - 1]).toMatchObject({ type: 'error', code: 'invalid_output' })
    expect(model.calls).toBe(1)
  })

  it('replays a cached outline box by box, with no model call and no cost', async () => {
    const ports = boardPorts()
    const model = twoBoxes()
    const first = await run(model, { ports, input: { kind: 'file', fileId: 'f-pdf' } })
    const again = await run(model, { ports, input: { kind: 'file', fileId: 'f-pdf' } })
    expect(model.calls).toHaveLength(1)
    expect(opsEvents(again.evs)).toHaveLength(2)
    expect(titles(again.sent)).toEqual(titles(first.sent))
    expect(again.evs.find((e) => e.type === 'usage')).toMatchObject({ tokensIn: 0, tokensOut: 0, costUsd: 0 })
  })

  it('caches only a whole, clean answer', async () => {
    const key = outlineCacheKey(fileHashOf(PDF), 'stub')
    const cut = textModel([FIRST_BOX], { end: { complete: false } })
    const shapeless = textModel([FIRST_BOX, '{"key":"b","nodes":"not a list"}]}'])
    for (const model of [cut, shapeless]) {
      const ports = boardPorts()
      const { evs } = await run(model, { ports, input: { kind: 'file', fileId: 'f-pdf' } })
      expect(evs[evs.length - 1].type).toBe('done')
      expect(evs.some((e) => e.type === 'warning' && /cut off|wrong shape/.test(e.message))).toBe(true)
      expect(await ports.outlineCache.get(key)).toBeNull()
    }
    const whole = textModel([FIRST_BOX.slice(0, -1), ']}'])
    const ports = boardPorts()
    await run(whole, { ports, input: { kind: 'file', fileId: 'f-pdf' } })
    expect(await ports.outlineCache.get(key)).toMatchObject({ boxes: [{ key: 'a', name: 'Energy' }] })
  })
})
