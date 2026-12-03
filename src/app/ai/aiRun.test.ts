import { describe, expect, it } from 'vitest'
import type { AiStreamEvent } from '../../shared/ai'
import { OP_SCHEMA_VERSION, type Op, type OpBatch } from '../../shared/ops'
import { buildRequest, consumeStream, initialRun, partialBatch, reduceRun, summarize, validateSource, type AiRunAction } from './aiRun'

const add: Op = { op: 'add_node', id: 'n1', clusterId: null, kind: 'concept', title: 'A', x: 0, y: 0 }
const batch: OpBatch = { batchId: 'b', schemaVersion: OP_SCHEMA_VERSION, boardId: 'bd', author: { type: 'ai', id: 'j' }, ops: [add], state: 'proposed', baseVersion: 0, createdAt: 'x' }
const run = (events: AiStreamEvent[]) => events.reduce(reduceRun, reduceRun(initialRun, { type: 'start' }))

describe('validateSource', () => {
  it('rejects empty input and bad urls', () => {
    expect(validateSource({ kind: 'topic', topic: '  ' })).toBe('ai.error.empty')
    expect(validateSource({ kind: 'text', text: 'hi' })).toBeNull()
    expect(validateSource({ kind: 'url', url: 'nope' })).toBe('ai.error.url')
    expect(validateSource({ kind: 'url', url: 'ftp://x.y' })).toBe('ai.error.url')
    expect(validateSource({ kind: 'url', url: 'https://a.b/c' })).toBeNull()
    expect(validateSource({ kind: 'file', fileId: '' })).toBe('ai.error.noFile')
  })
})

describe('buildRequest', () => {
  it('maps sources to C-3 requests and trims', () => {
    expect(buildRequest({ kind: 'topic', topic: ' Cells ' }, 'bd', 3)).toEqual({ kind: 'generate_map', boardId: 'bd', baseVersion: 3, input: { kind: 'topic', topic: 'Cells' } })
    expect(buildRequest({ kind: 'markdown', markdown: '# x' }, 'bd', 0)).toMatchObject({ kind: 'import_markdown', markdown: '# x' })
    expect(buildRequest({ kind: 'file', fileId: 'f1' }, 'bd', 0)).toMatchObject({ input: { kind: 'file', fileId: 'f1' } })
  })
})

describe('reduceRun', () => {
  it('follows a successful stream', () => {
    const s = run([
      { type: 'job', jobId: 'j', batchId: 'b', kind: 'generate_map' },
      { type: 'progress', stage: 'outline', fraction: 0.4 },
      { type: 'ops', ops: [add] },
      { type: 'warning', message: 'Removed 1 duplicate' },
      { type: 'done', batch },
    ])
    expect(s).toMatchObject({ phase: 'done', jobId: 'j', fraction: 1, warnings: ['Removed 1 duplicate'], batch })
    expect(summarize(s.ops)).toEqual({ boxes: 0, nodes: 1, links: 0 })
  })
  it('keeps partial ops when the stream fails', () => {
    const s = run([{ type: 'ops', ops: [add] }, { type: 'error', code: 'provider_error', message: 'boom', retryable: true }])
    expect(s).toMatchObject({ phase: 'failed', error: { code: 'provider_error', retryable: true } })
    expect(s.ops).toHaveLength(1)
  })
  it('turns what arrived before a failure into a proposed batch', () => {
    const s = run([{ type: 'job', jobId: 'j7', batchId: 'bt', kind: 'generate_map' }, { type: 'ops', ops: [add] }, { type: 'error', code: 'provider_error', message: 'boom', retryable: true }])
    expect(partialBatch(s, 'b1', 4)).toMatchObject({ boardId: 'b1', baseVersion: 4, state: 'proposed', author: { type: 'ai', id: 'j7' }, ops: [add] })
    expect(partialBatch(run([{ type: 'job', jobId: 'j7', batchId: 'bt', kind: 'generate_map' }, { type: 'error', code: 'provider_error', message: 'boom', retryable: true }]), 'b1', 4)).toBeUndefined() // nothing arrived
    expect(partialBatch(run([{ type: 'ops', ops: [add] }, { type: 'error', code: 'provider_error', message: 'boom', retryable: true }]), 'b1', 4)).toBeUndefined() // no job id
    expect(partialBatch(run([{ type: 'job', jobId: 'j', batchId: 'bt', kind: 'generate_map' }, { type: 'ops', ops: [add] }]), 'b1', 4)).toBeUndefined() // still running
  })
  it('treats cancel as a return to idle, not an error', () => {
    expect(run([{ type: 'progress', stage: 'ingest', fraction: 0.2 }, { type: 'error', code: 'cancelled', message: 'x', retryable: false }])).toEqual(initialRun)
  })
  it('records client-side failures as retryable', () => {
    expect(reduceRun(initialRun, { type: 'client_error', message: 'offline' }).error).toMatchObject({ code: 'client', retryable: true })
  })
})

async function* stream(events: AiStreamEvent[], then?: () => never): AsyncGenerator<AiStreamEvent> {
  for (const e of events) yield e
  if (then) then()
}
const finalState = async (events: AsyncIterable<AiStreamEvent>, signal?: AbortSignal) => {
  const actions: AiRunAction[] = []
  await consumeStream(events, (a) => actions.push(a), signal)
  return actions.reduce(reduceRun, reduceRun(initialRun, { type: 'start' }))
}

describe('consumeStream', () => {
  it('passes a normal stream through', async () => {
    const s = await finalState(stream([{ type: 'job', jobId: 'j', batchId: 'b', kind: 'generate_map' }, { type: 'done', batch }]))
    expect(s).toMatchObject({ phase: 'done', jobId: 'j' })
  })
  it('turns a stream that ends without a terminal event into a retryable error (never stuck "running")', async () => {
    const s = await finalState(stream([{ type: 'progress', stage: 'outline', fraction: 0.4 }, { type: 'ops', ops: [add] }]))
    expect(s.phase).toBe('failed')
    expect(s.error).toMatchObject({ code: 'internal', retryable: true })
    expect(s.ops).toHaveLength(1) // what arrived is kept
  })
  it('does not add a second error after a real terminal error', async () => {
    const s = await finalState(stream([{ type: 'error', code: 'provider_error', message: 'boom', retryable: true }]))
    expect(s.error).toMatchObject({ code: 'provider_error' })
  })
  it('treats a thrown abort as the user cancelling, back to idle', async () => {
    const ctrl = new AbortController()
    ctrl.abort()
    const s = await finalState(stream([], () => { throw new DOMException('aborted', 'AbortError') }), ctrl.signal)
    expect(s).toEqual(initialRun)
  })
  it('treats an abort that ends the stream silently as a cancel too', async () => {
    const ctrl = new AbortController()
    ctrl.abort()
    expect(await finalState(stream([]), ctrl.signal)).toEqual(initialRun)
  })
  it('passes other thrown errors to the caller', async () => {
    await expect(consumeStream(stream([], () => { throw new Error('network down') }), () => {})).rejects.toThrow('network down')
  })
})
