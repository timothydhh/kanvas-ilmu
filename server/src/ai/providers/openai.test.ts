import { describe, expect, it } from 'vitest'
import { ExpandDraftSchema } from '../draft'
import { ModelError, usageOfError } from '../model'
import { OpenAiAdapter, usageOf } from './openai'

const KEY = 'sk-proj-test-secret'
const MODEL = 'gpt-6.2-sol'
// What strict structured output writes: every field, null for the ones left out.
const written = '{"nodes":[{"key":"k1","title":"Light reactions","takeaway":null}]}'
const expand = { nodes: [{ key: 'k1', title: 'Light reactions' }] }

interface Sent {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

/** A fetch that answers every call with `reply` and records what was sent. */
function stub(reply: (sent: Sent) => Response) {
  const calls: Sent[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    const sent = { url: String(input), headers, body: JSON.parse(String(init?.body ?? '{}')) }
    calls.push(sent)
    init?.signal?.throwIfAborted()
    return reply(sent)
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

const usage = { input_tokens: 1000, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 500, output_tokens_details: { reasoning_tokens: 200 }, total_tokens: 1500 }

function response(text: string, extra: Record<string, unknown> = {}) {
  return {
    id: 'resp_1',
    object: 'response',
    created_at: 0,
    model: MODEL,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [{ id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
    usage,
    ...extra,
  }
}

const refusal = response('', {
  output: [{ id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'refusal', refusal: 'I cannot help with that.' }] }],
})

/** A streamed reply: the text in `pieces`, then the event that ends it. */
function sse(pieces: string[], end: Record<string, unknown> = { type: 'response.completed', response: response(pieces.join('')) }) {
  const events: Record<string, unknown>[] = [
    { type: 'response.created', response: response('', { status: 'in_progress', output: [], usage: null }) },
    ...pieces.map((delta) => ({ type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta, logprobs: [] })),
    end,
  ].map((e, i) => ({ ...e, sequence_number: i }))
  const body = events.map((e) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`).join('')
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

/** Runs a stream to its end: the pieces it yielded and what it returned. */
async function drain(gen: AsyncGenerator<string, unknown>) {
  const pieces: string[] = []
  for (;;) {
    const next = await gen.next()
    if (next.done) return { pieces, end: next.value }
    pieces.push(next.value)
  }
}

function apiError(status: number, code: string) {
  return Response.json({ error: { type: code, code, message: `upstream says ${code} for ${KEY}`, param: null } }, { status })
}

const request = (signal?: AbortSignal) => ({
  task: 'expand',
  system: 'You expand one node.',
  messages: [{ role: 'user' as const, content: 'Node: Photosynthesis' }],
  schema: ExpandDraftSchema,
  signal,
})

const adapter = (fetch: typeof globalThis.fetch, effort: 'low' | 'medium' = 'medium') => new OpenAiAdapter({ apiKey: KEY, model: MODEL, effort, fetch, maxRetries: 0 })

describe('OpenAiAdapter', () => {
  it('asks for strict structured output through the Responses API and returns the checked result with usage and cost', async () => {
    const { fetch, calls } = stub(() => Response.json(response(written)))
    const result = await adapter(fetch, 'low').generate(request())
    expect(result.output).toEqual(expand)
    expect(result.usage).toEqual({ model: MODEL, tokensIn: 1000, tokensOut: 500, costUsd: (1000 * 2 + 500 * 10) / 1_000_000 })

    const [sent] = calls
    expect(sent.url).toBe('https://api.openai.com/v1/responses')
    expect(sent.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(sent.body).toMatchObject({
      model: MODEL,
      instructions: 'You expand one node.',
      input: [{ role: 'user', content: 'Node: Photosynthesis' }],
      reasoning: { effort: 'low' },
      max_output_tokens: 16_000,
      store: false,
      text: { format: { type: 'json_schema', name: 'expand', strict: true } },
    })
    const schema = (sent.body.text as { format: { schema: { properties: { nodes: { items: { required: string[] } } } } } }).format.schema
    expect(schema.properties.nodes.items.required).toEqual(['key', 'title', 'takeaway'])
  })

  it('maps provider failures onto C-3 codes without echoing the key', async () => {
    const cases: [number, string, string, boolean][] = [
      [401, 'invalid_api_key', 'provider_auth', false],
      [403, 'permission_denied', 'provider_auth', false],
      [429, 'rate_limit_exceeded', 'provider_error', true],
      [500, 'server_error', 'provider_error', true],
      [400, 'invalid_request_error', 'provider_error', false],
    ]
    for (const [status, type, code, retryable] of cases) {
      const err = (await adapter(stub(() => apiError(status, type)).fetch).generate(request()).catch((e: unknown) => e)) as ModelError
      expect(err).toBeInstanceOf(ModelError)
      expect([err.code, err.retryable]).toEqual([code, retryable])
      expect(err.message).not.toContain(KEY)
    }
  })

  it('treats a network failure as a retryable provider error', async () => {
    const fetch = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof globalThis.fetch
    const err = (await adapter(fetch).generate(request()).catch((e: unknown) => e)) as ModelError
    expect([err.code, err.retryable]).toEqual(['provider_error', true])
  })

  it('rejects a refusal, a cut-off answer and output that breaks the schema, charging what they used', async () => {
    const cases: [ReturnType<typeof response>, string][] = [
      [refusal, 'provider_error'],
      [response('{"nodes":[{"key":"k1"', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), 'invalid_output'],
      [response('{"nodes":[]}'), 'invalid_output'],
      [response('not json'), 'invalid_output'],
    ]
    for (const [reply, code] of cases) {
      const err = (await adapter(stub(() => Response.json(reply)).fetch).generate(request()).catch((e: unknown) => e)) as ModelError
      expect(err.code).toBe(code)
      expect(err.retryable).toBe(false)
      expect(usageOfError(err)?.tokensIn).toBe(1000)
    }
  })

  it('lets an abort through untouched, so the pipeline reports it as cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const err = await adapter(stub(() => Response.json(response(written))).fetch).generate(request(controller.signal)).catch((e: unknown) => e)
    expect(err).not.toBeInstanceOf(ModelError)
  })

  it('streams the JSON text with the null fields taken out, without checking it', async () => {
    const pieces = ['{"nodes":[{"key":"k1","ti', 'tle":"Light reactions","take', 'away":null}]}']
    const { fetch, calls } = stub(() => sse(pieces))
    const { pieces: out, end } = await drain(adapter(fetch).streamJson(request()))
    expect(calls[0].body.stream).toBe(true)
    expect(JSON.parse(out.join(''))).toEqual(expand)
    expect(end).toEqual({ usage: usageOf(MODEL, usage), complete: true })
  })

  it('marks a streamed answer cut off at the token limit as incomplete', async () => {
    const cut = { type: 'response.incomplete', response: response('{"nodes":[', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }) }
    const { end } = await drain(adapter(stub(() => sse(['{"nodes":['], cut)).fetch).streamJson(request()))
    expect(end).toMatchObject({ complete: false })
  })

  it('rejects a streamed refusal and a failed response, and maps HTTP errors like generate does', async () => {
    const refused = { type: 'response.completed', response: refusal }
    const declined = (await drain(adapter(stub(() => sse([], refused)).fetch).streamJson(request())).catch((e: unknown) => e)) as ModelError
    expect([declined.code, declined.retryable]).toEqual(['provider_error', false])

    const failed = { type: 'response.failed', response: response('', { status: 'failed', error: { code: 'server_error', message: 'boom' } }) }
    const broke = (await drain(adapter(stub(() => sse(['{"nodes":['], failed)).fetch).streamJson(request())).catch((e: unknown) => e)) as ModelError
    expect([broke.code, broke.retryable]).toEqual(['provider_error', true])
    expect(usageOfError(broke)?.tokensIn).toBe(1000)

    const auth = (await drain(adapter(stub(() => apiError(401, 'invalid_api_key')).fetch).streamJson(request())).catch((e: unknown) => e)) as ModelError
    expect(auth.code).toBe('provider_auth')
  })

  it('attaches an estimate of what a stream used when it breaks part way', async () => {
    const delta = { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: '{"nodes":[{"key":"k1"', logprobs: [], sequence_number: 1 }
    let reads = 0
    // The connection drops on the read after the first event.
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (reads++) controller.error(new TypeError('socket hang up'))
        else controller.enqueue(new TextEncoder().encode(`event: ${delta.type}\ndata: ${JSON.stringify(delta)}\n\n`))
      },
    })
    const fetch = (async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } })) as typeof globalThis.fetch
    const err = await drain(adapter(fetch).streamJson(request())).catch((e: unknown) => e)
    const used = usageOfError(err)
    expect(used?.tokensOut).toBe(Math.ceil('{"nodes":[{"key":"k1"'.length / 4))
    expect(used?.tokensIn).toBeGreaterThan(0)
  })
})

describe('usageOf', () => {
  it('prices cached input, cache writes and long prompts, and leaves unknown models unpriced', () => {
    const cached = usageOf('gpt-6.2-astra', { input_tokens: 10_000, input_tokens_details: { cached_tokens: 8_000, cache_write_tokens: 1_000 }, output_tokens: 1_000 })
    expect(cached.costUsd).toBeCloseTo((1_000 * 8 + 8_000 * 0.4 + 1_000 * 10 + 1_000 * 40) / 1_000_000)
    const long = usageOf('gpt-6.1-terra', { input_tokens: 300_000, output_tokens: 1_000 })
    expect(long.costUsd).toBeCloseTo((300_000 * 2 + 1_000 * 7.5) / 1_000_000)
    expect(usageOf('gpt-6-luna-2026-09-01', { input_tokens: 200_000, output_tokens: 0 }).costUsd).toBeCloseTo(0.02)
    expect(usageOf('gpt-6.2-astra-law', { input_tokens: 1, output_tokens: 1 }).costUsd).toBeUndefined()
  })
})
