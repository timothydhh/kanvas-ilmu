import { describe, expect, it } from 'vitest'
import type { AiJobRequest, AiStreamEvent, AssistantHistory, AssistantRequest, SearchResponse } from '../../shared/ai'
import type { ApiError } from '../../shared/api'
import { aiRecordings, generateMapTopic, toNdjson } from '../../shared/fixtures/ai'
import { createMockApi } from '../mockApi'
import { createRealAi, type RealAiOptions } from './ai'

// ---------------------------------------------------------------- fake server

const enc = new TextEncoder()
const line = (e: unknown) => `${JSON.stringify(e)}\n`

/** A response body fed by hand, so a test decides what has arrived when. */
function controlledBody() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(c) { ctrl = c },
    cancel() { cancelled = true },
  })
  return {
    stream,
    push(...chunks: (string | Uint8Array)[]) {
      for (const c of chunks) ctrl.enqueue(typeof c === 'string' ? enc.encode(c) : c)
    },
    end: () => ctrl.close(),
    fail: (err: unknown) => ctrl.error(err),
    get cancelled() { return cancelled },
  }
}

/** A body that hands out `chunks` one read at a time, then ends. */
function bodyOf(...chunks: (string | Uint8Array)[]) {
  const b = controlledBody()
  b.push(...chunks)
  b.end()
  return b.stream
}

const ndjson = (body: ReadableStream<Uint8Array> | null) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } })
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>

function setup(handler: Handler, getToken: RealAiOptions['getToken'] = () => 'tok') {
  const calls: { url: string; init: RequestInit }[] = []
  const fetch = (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init })
    return Promise.resolve().then(() => handler(String(input), init))
  }
  return { ai: createRealAi({ baseUrl: 'https://api.test/', fetch, getToken }), calls }
}

async function collect(run: AsyncIterable<AiStreamEvent>) {
  const out: AiStreamEvent[] = []
  for await (const ev of run) out.push(ev)
  return out
}

/** Lets every pending promise settle. */
const tick = () => new Promise((r) => setTimeout(r, 0))

/** Like a real fetch: rejects with an AbortError when the signal aborts. */
const abortable = (init: RequestInit) =>
  new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError'))))

const request: AiJobRequest = generateMapTopic.request
const job: AiStreamEvent = { type: 'job', jobId: 'job-1', batchId: 'batch-1', kind: 'generate_map' }
const progress: AiStreamEvent = { type: 'progress', stage: 'outline', fraction: 0.5 }
const ops: AiStreamEvent = { type: 'ops', ops: [{ op: 'add_cluster', id: 'c1', name: 'Box', theme: 'emerald', x: 0, y: 0, w: 300, h: 200 }] }
const done: AiStreamEvent = { type: 'done', batch: null }
const providerError: AiStreamEvent = { type: 'error', code: 'provider_error', message: 'The model is busy.', retryable: true }
const cancelled = { type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false }
const internal = { type: 'error', code: 'internal', retryable: true }

// ---------------------------------------------------------------- request

describe('real AI client: request', () => {
  it('POSTs the job as JSON to /ai/jobs with the bearer token and the signal', async () => {
    const { ai, calls } = setup(() => ndjson(bodyOf(line(job), line(done))))
    const ac = new AbortController()
    await collect(ai.run(request, ac.signal))
    expect(calls).toHaveLength(1)
    const { url, init } = calls[0]
    expect(url).toBe('https://api.test/ai/jobs')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' })
    expect(JSON.parse(String(init.body))).toEqual(request)
    expect(init.signal).toBe(ac.signal)
  })

  it('ends with a sign-in error and sends nothing when signed out', async () => {
    const { ai, calls } = setup(() => ndjson(bodyOf(line(job), line(done))), async () => null)
    expect(await collect(ai.run(request))).toEqual([{ type: 'error', code: 'internal', message: 'Sign in to continue.', retryable: false }])
    expect(calls).toHaveLength(0)
  })
})

// ---------------------------------------------------------------- stream

describe('real AI client: NDJSON stream', () => {
  it('yields the events in order', async () => {
    const { ai } = setup(() => ndjson(bodyOf(line(job) + line(progress), line(ops), line(done))))
    expect(await collect(ai.run(request))).toEqual([job, progress, ops, done])
  })

  it('joins a line that is split across chunks', async () => {
    const wire = line(job) + line(progress) + line(done)
    const cut = wire.indexOf('"stage"')
    const { ai } = setup(() => ndjson(bodyOf(wire.slice(0, cut), wire.slice(cut, cut + 3), wire.slice(cut + 3))))
    expect(await collect(ai.run(request))).toEqual([job, progress, done])
  })

  it('decodes multi-byte characters that a chunk cuts in half', async () => {
    const warning: AiStreamEvent = { type: 'warning', message: 'Café notes 🧠 merged' }
    const bytes = enc.encode(line(job) + line(warning) + line(done))
    const e = bytes.indexOf(0xc3) // first byte of "é" (2 bytes)
    const brain = bytes.indexOf(0xf0) // first byte of the emoji (4 bytes)
    const chunks = [bytes.slice(0, e + 1), bytes.slice(e + 1, brain + 2), bytes.slice(brain + 2, brain + 3), bytes.slice(brain + 3)]
    const { ai } = setup(() => ndjson(bodyOf(...chunks)))
    expect(await collect(ai.run(request))).toEqual([job, warning, done])
  })

  it('ignores blank lines and accepts a last line without a newline', async () => {
    const { ai } = setup(() => ndjson(bodyOf('\n', line(job), '  \n\r\n', line(ops), JSON.stringify(done))))
    expect(await collect(ai.run(request))).toEqual([job, ops, done])
  })

  it('skips event types it does not know yet', async () => {
    const { ai } = setup(() => ndjson(bodyOf(line(job), line({ type: 'from_the_future', x: 1 }), line(done))))
    expect(await collect(ai.run(request))).toEqual([job, done])
  })

  it('ends with a retryable internal error when the body ends without done or error', async () => {
    const { ai } = setup(() => ndjson(bodyOf(line(job), line(ops))))
    const events = await collect(ai.run(request))
    expect(events.slice(0, 2)).toEqual([job, ops])
    expect(events).toHaveLength(3)
    expect(events[2]).toMatchObject(internal)
  })

  it('treats a 2xx without a body as ended early', async () => {
    const { ai } = setup(() => ndjson(null))
    const events = await collect(ai.run(request))
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject(internal)
  })

  it.each(['{"type":"ops",', 'not json', '42', 'null', '[]', '{"kind":"job"}', '{"type":7}'])('ends with a retryable internal error on the malformed line %s and stops reading', async (bad) => {
    const body = controlledBody()
    body.push(line(job), `${bad}\n`, line(ops), line(done))
    const { ai } = setup(() => ndjson(body.stream))
    const events = await collect(ai.run(request))
    expect(events).toHaveLength(2)
    expect(events[0]).toEqual(job)
    expect(events[1]).toMatchObject(internal)
    expect(body.cancelled).toBe(true)
  })

  it('delivers ops as they arrive, so they are usable before a later error', async () => {
    const body = controlledBody()
    const { ai } = setup(() => ndjson(body.stream))
    const iter = ai.run(request)[Symbol.asyncIterator]()
    body.push(line(job), line(ops))
    expect(await iter.next()).toEqual({ done: false, value: job })
    expect(await iter.next()).toEqual({ done: false, value: ops })
    body.push(line(providerError))
    expect(await iter.next()).toEqual({ done: false, value: providerError })
    expect(await iter.next()).toEqual({ done: true, value: undefined })
  })

  it('yields nothing after a terminal event and stops reading', async () => {
    const body = controlledBody()
    body.push(line(job), line(done), line(ops), line(providerError))
    const { ai } = setup(() => ndjson(body.stream))
    expect(await collect(ai.run(request))).toEqual([job, done])
    expect(body.cancelled).toBe(true)
  })

  it('releases the body when it hands over the terminal event, even if next() is never called again', async () => {
    const body = controlledBody()
    body.push(line(job), line(done))
    const { ai } = setup(() => ndjson(body.stream))
    const iter = ai.run(request)[Symbol.asyncIterator]()
    await iter.next()
    expect(await iter.next()).toEqual({ done: false, value: done })
    expect(body.cancelled).toBe(true)
  })

  it('turns a connection lost mid-stream into a retryable internal error', async () => {
    const body = controlledBody()
    body.push(line(job), line(ops))
    const { ai } = setup(() => ndjson(body.stream))
    const iter = ai.run(request)[Symbol.asyncIterator]()
    await iter.next()
    await iter.next()
    body.fail(new TypeError('network error'))
    expect((await iter.next()).value).toMatchObject(internal)
    expect((await iter.next()).done).toBe(true)
  })

  it('cancels the body when the caller stops early', async () => {
    const body = controlledBody()
    body.push(line(job), line(ops))
    const { ai } = setup(() => ndjson(body.stream))
    for await (const ev of ai.run(request)) if (ev.type === 'job') break
    expect(body.cancelled).toBe(true)
  })
})

// ---------------------------------------------------------------- HTTP and network errors

const apiError = (code: ApiError['code'], retryable: boolean): ApiError => ({ kind: 'api_error', code, message: `server says ${code}`, retryable })

describe('real AI client: errors before the stream', () => {
  it.each([
    [400, apiError('invalid_input', false), 'internal'],
    [401, apiError('unauthorized', false), 'internal'],
    [403, apiError('forbidden', false), 'internal'],
    [404, apiError('not_found', false), 'internal'],
    [409, apiError('conflict', true), 'internal'],
    [429, apiError('quota_exceeded', false), 'quota_exceeded'],
    [429, apiError('rate_limited', true), 'quota_exceeded'],
    [500, apiError('internal', true), 'internal'],
  ] as const)('HTTP %i with an ApiError body becomes one error event', async (status, body, code) => {
    const { ai } = setup(() => json(status, body))
    expect(await collect(ai.run(request))).toEqual([{ type: 'error', code, message: body.message, retryable: body.retryable }])
  })

  it.each([
    [502, 'internal', true],
    [429, 'quota_exceeded', true],
    [404, 'internal', false],
  ] as const)('HTTP %i without an ApiError body is mapped from the status', async (status, code, retryable) => {
    const { ai } = setup(() => new Response('<html>Bad gateway</html>', { status, headers: { 'Content-Type': 'text/html' } }))
    const events = await collect(ai.run(request))
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'error', code, retryable })
  })

  it('turns a network failure into a retryable internal error', async () => {
    const { ai } = setup(() => Promise.reject(new TypeError('Failed to fetch')))
    const events = await collect(ai.run(request))
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject(internal)
  })

  it('maps an ApiError from getToken without calling the server', async () => {
    const { ai, calls } = setup(() => ndjson(bodyOf(line(job), line(done))), () => Promise.reject(apiError('unauthorized', false)))
    expect(await collect(ai.run(request))).toEqual([{ type: 'error', code: 'internal', message: 'server says unauthorized', retryable: false }])
    expect(calls).toHaveLength(0)
  })

  it('reports a getToken failure as a sign-in problem, not a network one', async () => {
    const { ai, calls } = setup(() => ndjson(bodyOf(line(job), line(done))), () => Promise.reject(new Error('refresh failed')))
    expect(await collect(ai.run(request))).toEqual([{ type: 'error', code: 'internal', message: "Couldn't confirm you're signed in. Sign in again.", retryable: false }])
    expect(calls).toHaveLength(0)
  })

  it('reads only the start of a huge error body and cancels the rest', async () => {
    const body = controlledBody()
    const { ai } = setup(() => new Response(body.stream, { status: 502, headers: { 'Content-Type': 'text/html' } }))
    const big = '<p>' + 'x'.repeat(16 * 1024) + '</p>'
    // More than the cap is queued, and the body never ends: an unbounded read would hang here.
    body.push(big, big, big, big, big)
    const events = await collect(ai.run(request))
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'error', code: 'internal', retryable: true })
    expect(body.cancelled).toBe(true)
  })
})

// ---------------------------------------------------------------- abort

describe('real AI client: abort', () => {
  it('is cancelled without a request when the signal is already aborted', async () => {
    const { ai, calls } = setup(() => ndjson(bodyOf(line(job), line(done))))
    const ac = new AbortController()
    ac.abort()
    expect(await collect(ai.run(request, ac.signal))).toEqual([cancelled])
    expect(calls).toHaveLength(0)
  })

  it.each([
    ['rejects with AbortError', (_: string, init: RequestInit) => abortable(init)],
    ['ignores the signal', () => new Promise<Response>(() => {})],
  ])('is cancelled while the request is in flight, when fetch %s', async (_, handler) => {
    const { ai, calls } = setup(handler)
    const ac = new AbortController()
    const iter = ai.run(request, ac.signal)[Symbol.asyncIterator]()
    const next = iter.next()
    await tick()
    expect(calls).toHaveLength(1)
    ac.abort()
    expect(await next).toEqual({ done: false, value: cancelled })
    expect(await iter.next()).toEqual({ done: true, value: undefined })
  })

  it.each([
    ['ignores the signal', false],
    ['errors the body with AbortError', true],
  ])('is cancelled while waiting for data, when fetch %s', async (_, errorsBody) => {
    const body = controlledBody()
    body.push(line(job))
    const ac = new AbortController()
    const { ai } = setup((_url, init) => {
      if (errorsBody) init.signal?.addEventListener('abort', () => body.fail(new DOMException('The operation was aborted.', 'AbortError')))
      return ndjson(body.stream)
    })
    const iter = ai.run(request, ac.signal)[Symbol.asyncIterator]()
    expect(await iter.next()).toEqual({ done: false, value: job })
    const next = iter.next()
    await tick()
    ac.abort()
    expect(await next).toEqual({ done: false, value: cancelled })
    expect(await iter.next()).toEqual({ done: true, value: undefined })
    if (!errorsBody) expect(body.cancelled).toBe(true)
  })

  it('is cancelled between events that already arrived, and cancels the body', async () => {
    const body = controlledBody()
    body.push(line(job) + line(progress) + line(ops))
    const ac = new AbortController()
    const { ai } = setup(() => ndjson(body.stream))
    const events: AiStreamEvent[] = []
    for await (const ev of ai.run(request, ac.signal)) {
      events.push(ev)
      if (ev.type === 'job') ac.abort()
    }
    expect(events).toEqual([job, cancelled])
    expect(body.cancelled).toBe(true)
  })

  it('adds nothing when the abort comes after the terminal event', async () => {
    const ac = new AbortController()
    const { ai } = setup(() => ndjson(bodyOf(line(job), line(done))))
    const events: AiStreamEvent[] = []
    for await (const ev of ai.run(request, ac.signal)) {
      events.push(ev)
      if (ev.type === 'done') ac.abort()
    }
    expect(events).toEqual([job, done])
  })

  it('uses the same cancelled event as the mock', async () => {
    const mock = createMockApi()
    await mock.auth.signInWithEmail('ana@example.com')
    const [ws] = await mock.workspaces.list()
    const project = await mock.projects.create({ workspaceId: ws.id, folderId: null, name: 'Bio', type: 'study' })
    const [board] = await mock.boards.list(project.id)
    const ac = new AbortController()
    ac.abort()
    const fromMock = await collect(mock.ai.run({ ...request, boardId: board.id }, ac.signal))
    const { ai } = setup(() => ndjson(bodyOf(line(job), line(done))))
    expect(await collect(ai.run(request, ac.signal))).toEqual([fromMock[fromMock.length - 1]])
  })
})

// ---------------------------------------------------------------- contract

describe.each(aiRecordings)('real AI client reads the recorded stream: $name', ({ request: recorded, events }) => {
  it.each([1, 5, 64, 100_000])('in %i-byte chunks, giving the same events', async (size) => {
    const bytes = enc.encode(toNdjson(events))
    const chunks: Uint8Array[] = []
    for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.slice(i, i + size))
    const { ai, calls } = setup(() => ndjson(bodyOf(...chunks)))
    expect(await collect(ai.run(recorded))).toEqual(events)
    expect(JSON.parse(String(calls[0].init.body))).toEqual(recorded)
  })
})

// ---------------------------------------------------------------- outcome

describe('real AI client: reportOutcome', () => {
  const outcome = { decision: 'accepted_partial', proposedNodes: 5, acceptedNodes: 3 } as const

  it('POSTs the outcome to /ai/jobs/:jobId/outcome', async () => {
    const { ai, calls } = setup(() => new Response(null, { status: 204 }))
    await expect(ai.reportOutcome('job/1', outcome)).resolves.toBeUndefined()
    expect(calls[0].url).toBe('https://api.test/ai/jobs/job%2F1/outcome')
    expect(calls[0].init.method).toBe('POST')
    expect(calls[0].init.headers).toMatchObject({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' })
    expect(JSON.parse(String(calls[0].init.body))).toEqual(outcome)
  })

  it('rejects with the ApiError from the body', async () => {
    const body = apiError('conflict', true)
    const { ai } = setup(() => json(409, body))
    await expect(ai.reportOutcome('job-1', outcome)).rejects.toEqual(body)
  })

  it('rejects with an ApiError made from the status when the body is not one', async () => {
    const { ai } = setup(() => new Response('oops', { status: 503 }))
    await expect(ai.reportOutcome('job-1', outcome)).rejects.toMatchObject({ kind: 'api_error', code: 'internal', retryable: true })
  })

  it('rejects with unauthorized when getToken fails', async () => {
    const { ai, calls } = setup(() => new Response(null, { status: 204 }), () => Promise.reject(new Error('refresh failed')))
    await expect(ai.reportOutcome('job-1', outcome)).rejects.toMatchObject({ kind: 'api_error', code: 'unauthorized', retryable: false })
    expect(calls).toHaveLength(0)
  })

  it('rejects with unauthorized and sends nothing when signed out', async () => {
    const { ai, calls } = setup(() => new Response(null, { status: 204 }), () => null)
    await expect(ai.reportOutcome('job-1', outcome)).rejects.toEqual({ kind: 'api_error', code: 'unauthorized', message: 'Sign in to continue.', retryable: false })
    expect(calls).toHaveLength(0)
  })

  it('rejects with an offline ApiError on a network failure', async () => {
    const { ai } = setup(() => Promise.reject(new TypeError('Failed to fetch')))
    await expect(ai.reportOutcome('job-1', outcome)).rejects.toMatchObject({ kind: 'api_error', code: 'offline', retryable: true })
  })
})

// ---------------------------------------------------------------- key test

describe('real AI client: testKey', () => {
  const request = { provider: 'anthropic', apiKey: 'sk-ant-secret', model: 'claude-opus-5-5' } as const

  it('POSTs the request to /ai/keys/test and resolves with the answer', async () => {
    const { ai, calls } = setup(() => json(200, { ok: true }))
    await expect(ai.testKey(request)).resolves.toEqual({ ok: true })
    expect(calls[0].url).toBe('https://api.test/ai/keys/test')
    expect(calls[0].init.method).toBe('POST')
    expect(calls[0].init.headers).toMatchObject({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' })
    expect(JSON.parse(String(calls[0].init.body))).toEqual(request)
  })

  it('resolves a failed check instead of rejecting, keeping codes it does not know', async () => {
    const failed = { ok: false, code: 'provider_auth', message: 'The AI provider rejected the API key.', retryable: false }
    await expect(setup(() => json(200, failed)).ai.testKey(request)).resolves.toEqual(failed)
    const newer = { ok: false, code: 'key_expired', message: 'Expired.', retryable: false }
    await expect(setup(() => json(200, newer)).ai.testKey(request)).resolves.toEqual(newer)
  })

  it('rejects with internal when a 200 body is not a key test answer', async () => {
    for (const body of ['<html>proxy</html>', '{"ok":"yes"}', '{"ok":false}', 'null']) {
      const { ai } = setup(() => new Response(body, { status: 200 }))
      await expect(ai.testKey(request), body).rejects.toMatchObject({ kind: 'api_error', code: 'internal' })
    }
  })

  it('rejects with the ApiError from the body', async () => {
    const body = apiError('invalid_input', false)
    await expect(setup(() => json(400, body)).ai.testKey(request)).rejects.toEqual(body)
  })

  it('rejects with unauthorized and sends nothing when signed out', async () => {
    const { ai, calls } = setup(() => json(200, { ok: true }), () => null)
    await expect(ai.testKey(request)).rejects.toEqual({ kind: 'api_error', code: 'unauthorized', message: 'Sign in to continue.', retryable: false })
    expect(calls).toHaveLength(0)
  })

  it('rejects with unauthorized when getToken fails, and offline on a network failure', async () => {
    const noToken = setup(() => json(200, { ok: true }), () => Promise.reject(new Error('refresh failed')))
    await expect(noToken.ai.testKey(request)).rejects.toMatchObject({ kind: 'api_error', code: 'unauthorized', retryable: false })
    expect(noToken.calls).toHaveLength(0)
    const { ai } = setup(() => Promise.reject(new TypeError('Failed to fetch')))
    await expect(ai.testKey(request)).rejects.toMatchObject({ kind: 'api_error', code: 'offline', retryable: true })
  })
})

// ---------------------------------------------------------------- assistant (U11)

describe('real AI client: assistant', () => {
  const message: AssistantRequest = { boardId: 'b1', baseVersion: 3, message: 'make me a map', fileIds: ['f1'], conversationId: null }
  const routed: AiStreamEvent = { type: 'job', jobId: 'job-1', batchId: 'batch-1', kind: 'generate_map', conversationId: 'conv-1' }
  const sources: AiStreamEvent = { type: 'sources', messageId: 'm1', sources: [{ kind: 'file', fileId: 'f1', page: 2, quote: 'Water boils' }, { kind: 'web', url: 'https://en.wikipedia.org/wiki/Water', title: 'Water' }] }
  const factCheck: AiStreamEvent = { type: 'fact_check', checks: [{ target: { nodeId: 'n1' }, verdict: 'unsupported', note: 'Not in the material.' }, { target: { messageId: 'm1' }, verdict: 'supported' }] }

  it('POSTs the message to /ai/assistant and streams it like a job, U14 events included', async () => {
    const { ai, calls } = setup(() => ndjson(bodyOf(line(routed), line(sources), line(factCheck), line(done))))
    const ac = new AbortController()
    expect(await collect(ai.assistant(message, ac.signal))).toEqual([routed, sources, factCheck, done])
    const { url, init } = calls[0]
    expect(url).toBe('https://api.test/ai/assistant')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok', Accept: 'application/x-ndjson' })
    expect(JSON.parse(String(init.body))).toEqual(message)
    expect(init.signal).toBe(ac.signal)
  })

  it('keeps the stream guarantees: a cut response ends with a retryable internal error', async () => {
    const { ai } = setup(() => ndjson(bodyOf(line(routed))))
    expect(await collect(ai.assistant(message))).toEqual([routed, expect.objectContaining(internal)])
  })
})

describe('real AI client: history', () => {
  const history: AssistantHistory = {
    conversationId: 'conv/1',
    messages: [
      { id: 'm1', role: 'user', text: 'quiz me', createdAt: '2026-12-05T08:00:00Z', batchId: null },
      { id: 'm2', role: 'friend', text: 'Which gas do plants take in?', createdAt: '2026-12-05T08:00:02Z', batchId: null, choices: { options: [{ id: 'a', label: 'CO2' }] }, sources: [] },
    ],
  }

  it('GETs the conversation of the board and resolves with it', async () => {
    const { ai, calls } = setup(() => json(200, history))
    await expect(ai.history('b/1', 'conv/1')).resolves.toEqual(history)
    expect(calls[0].url).toBe('https://api.test/ai/boards/b%2F1/conversations/conv%2F1')
    expect(calls[0].init.method).toBe('GET')
    expect(calls[0].init.body).toBeUndefined()
    expect(calls[0].init.headers).toMatchObject({ Authorization: 'Bearer tok' })
  })

  it('rejects with not_found for a conversation the caller does not have on this board', async () => {
    const body = apiError('not_found', false)
    await expect(setup(() => json(404, body)).ai.history('b1', 'conv-1')).rejects.toEqual(body)
  })

  it('rejects with internal when a 200 body is not a history', async () => {
    await expect(setup(() => new Response('<html>', { status: 200 })).ai.history('b1', 'conv-1')).rejects.toMatchObject({ code: 'internal' })
    await expect(setup(() => json(200, { messages: 'none' })).ai.history('b1', 'conv-1')).rejects.toMatchObject({ code: 'internal' })
  })

  it('rejects with unauthorized and sends nothing when signed out', async () => {
    const { ai, calls } = setup(() => json(200, history), () => null)
    await expect(ai.history('b1', 'conv-1')).rejects.toMatchObject({ code: 'unauthorized' })
    expect(calls).toHaveLength(0)
  })
})

describe('real AI client: search (U13)', () => {
  const answer: SearchResponse = {
    results: [
      { nodeId: 'n1', title: 'Mitochondria', snippet: 'They make ATP.', source: 'board', confidence: 1 },
      { title: 'Ribosome', snippet: 'A machine.', source: 'web', url: 'https://en.wikipedia.org/wiki/Ribosome', confidence: 0.45 },
    ],
  }

  it('POSTs the request and resolves with the hits', async () => {
    const { ai, calls } = setup(() => json(200, answer))
    await expect(ai.search({ projectId: 'p1', boardId: 'b1', query: 'atp', scope: { clusterId: 'c1' } })).resolves.toEqual(answer)
    expect(calls[0].url).toBe('https://api.test/ai/search')
    expect(calls[0].init.method).toBe('POST')
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ projectId: 'p1', boardId: 'b1', query: 'atp', scope: { clusterId: 'c1' } })
  })

  it('drops hits it cannot show, and rejects with internal when the body is not results', async () => {
    await expect(setup(() => json(200, { results: [answer.results[0], { title: 3 }, null] })).ai.search({ projectId: 'p1', query: 'atp' })).resolves.toEqual({ results: [answer.results[0]] })
    await expect(setup(() => json(200, { hits: [] })).ai.search({ projectId: 'p1', query: 'atp' })).rejects.toMatchObject({ code: 'internal' })
  })

  it('passes the signal, and a search the user typed past rejects as aborted, not offline', async () => {
    const ctrl = new AbortController()
    const { ai, calls } = setup((_url, init) => {
      ctrl.abort()
      init.signal?.throwIfAborted()
      return json(200, answer)
    })
    const err = await ai.search({ projectId: 'p1', query: 'atp' }, ctrl.signal).catch((e: unknown) => e)
    expect(calls[0].init.signal).toBe(ctrl.signal)
    expect(err).toBeInstanceOf(DOMException)
    expect((err as DOMException).name).toBe('AbortError')
  })
})
