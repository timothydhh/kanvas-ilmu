import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ExpandDraftSchema } from '../draft'
import { ModelError, usageOfError } from '../model'
import { png, TINY_PNG_BASE64 } from '../vision/testImages'
import { AnthropicAdapter, usageOf } from './anthropic'

const KEY = 'sk-ant-test-secret'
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

function message(text: string, extra: Record<string, unknown> = {}) {
  return Response.json({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    ...extra,
  })
}

/** A streamed reply that writes `pieces` as text deltas, then stops for `stop`. */
function sse(pieces: string[], stop = 'end_turn', model = 'claude-opus-5-5') {
  const events: Record<string, unknown>[] = [
    {
      type: 'message_start',
      message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...pieces.map((text) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 500 } },
    { type: 'message_stop' },
  ]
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

function apiError(status: number, type: string) {
  return Response.json({ type: 'error', error: { type, message: `upstream says ${type} for ${KEY}` } }, { status })
}

const request = (signal?: AbortSignal) => ({
  task: 'expand',
  system: 'You expand one node.',
  messages: [{ role: 'user' as const, content: 'Node: Photosynthesis' }],
  schema: ExpandDraftSchema,
  signal,
})

const adapter = (fetch: typeof globalThis.fetch, model = 'claude-opus-5-5') => new AnthropicAdapter({ apiKey: KEY, model, fetch, maxRetries: 0 })

describe('AnthropicAdapter', () => {
  it('asks for structured output and returns the parsed result with usage and cost', async () => {
    const { fetch, calls } = stub(() => message(JSON.stringify(expand)))
    const res = await adapter(fetch).generate(request())

    expect(res.output).toEqual(expand)
    expect(res.usage).toEqual({ model: 'claude-opus-5-5', tokensIn: 1000, tokensOut: 500, costUsd: 0.014 })
    const [sent] = calls
    expect(sent.url).toMatch(/\/v1\/messages/)
    expect(sent.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(sent.body).toMatchObject({
      model: 'claude-opus-5-5',
      system: 'You expand one node.',
      messages: [{ role: 'user', content: 'Node: Photosynthesis' }],
      output_config: { effort: 'medium', format: { type: 'json_schema' } },
      fallbacks: 'default',
    })
    expect(sent.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01')
    expect(sent.body).not.toHaveProperty('temperature')
  })

  it('leaves out the refusal fallback on models that do not take it', async () => {
    const { fetch, calls } = stub(() => message(JSON.stringify(expand), { model: 'claude-haiku-5-5' }))
    await adapter(fetch, 'claude-haiku-5-5').generate(request())
    expect(calls[0].body).not.toHaveProperty('fallbacks')
    expect(calls[0].headers['anthropic-beta'] ?? '').not.toContain('server-side-fallback')
  })

  it('maps provider failures onto C-3 codes without echoing the key', async () => {
    const cases: [number, string, string, boolean][] = [
      [401, 'authentication_error', 'provider_auth', false],
      [403, 'permission_error', 'provider_auth', false],
      [429, 'rate_limit_error', 'provider_error', true],
      [529, 'overloaded_error', 'provider_error', true],
      [500, 'api_error', 'provider_error', true],
      [400, 'invalid_request_error', 'provider_error', false],
      [404, 'not_found_error', 'provider_error', false],
    ]
    for (const [status, type, code, retryable] of cases) {
      const { fetch } = stub(() => apiError(status, type))
      const err = await adapter(fetch).generate(request()).catch((e: unknown) => e)
      expect(err, `${status}`).toBeInstanceOf(ModelError)
      expect(err).toMatchObject({ code, retryable })
      expect((err as Error).message).not.toContain(KEY)
    }
  })

  it('treats a network failure as a retryable provider error', async () => {
    const fetch = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof globalThis.fetch
    await expect(adapter(fetch).generate(request())).rejects.toMatchObject({ code: 'provider_error', retryable: true })
  })

  it('rejects a refusal, a cut-off answer and output that breaks the schema', async () => {
    const refusal = stub(() => message('', { stop_reason: 'refusal', content: [] }))
    await expect(adapter(refusal.fetch).generate(request())).rejects.toMatchObject({ code: 'provider_error', retryable: false })

    const cut = stub(() => message('{"nodes": [', { stop_reason: 'max_tokens' }))
    await expect(adapter(cut.fetch).generate(request())).rejects.toMatchObject({ code: 'invalid_output' })

    // Six nodes: the API can't enforce maxItems, so the client-side check has to catch it.
    const tooMany = { nodes: Array.from({ length: 6 }, (_, i) => ({ key: `k${i}`, title: `Node ${i}` })) }
    const loose = stub(() => message(JSON.stringify(tooMany)))
    await expect(adapter(loose.fetch).generate(request())).rejects.toMatchObject({ code: 'invalid_output' })

    const notJson = stub(() => message('Sure! Here are some nodes.'))
    await expect(adapter(notJson.fetch).generate(request())).rejects.toMatchObject({ code: 'invalid_output' })
  })

  it('lets an abort through untouched, so the pipeline reports it as cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const { fetch } = stub(() => message(JSON.stringify(expand)))
    const err = await adapter(fetch).generate(request(controller.signal)).catch((e: unknown) => e)
    expect(err).not.toBeInstanceOf(ModelError)
  })

  it('works with any Zod schema, not only the draft ones', async () => {
    const schema = z.strictObject({ answer: z.enum(['yes', 'no']) })
    const { fetch } = stub(() => message('{"answer":"yes"}'))
    const res = await adapter(fetch).generate({ ...request(), schema })
    expect(res.output.answer).toBe('yes')
  })
})

describe('usageOf', () => {
  it('streams the JSON text as it arrives, with the schema and without checking it', async () => {
    // Breaks ExpandDraftSchema on purpose: streamed pieces are checked by the caller, not here.
    const pieces = ['{"nodes":[', '{"key":"k1","title":""}', ']}']
    const { fetch, calls } = stub(() => sse(pieces))
    const { pieces: got, end } = await drain(adapter(fetch).streamJson(request()))

    expect(got).toEqual(pieces)
    expect(end).toEqual({ usage: { model: 'claude-opus-5-5', tokensIn: 1000, tokensOut: 500, costUsd: 0.014 }, complete: true })
    expect(calls[0].body).toMatchObject({ stream: true, output_config: { effort: 'medium', format: { type: 'json_schema' } }, fallbacks: 'default' })
    expect(JSON.stringify(calls[0].body.output_config)).toContain('"title"')
  })

  it('marks a streamed answer cut off at the token limit as incomplete', async () => {
    const { fetch } = stub(() => sse(['{"nodes":[{"key":"k1"'], 'max_tokens'))
    const { end } = await drain(adapter(fetch).streamJson(request()))
    expect(end).toMatchObject({ complete: false })
  })

  it('rejects a streamed refusal and maps stream failures like generate does', async () => {
    const refusal = await drain(adapter(stub(() => sse([], 'refusal')).fetch).streamJson(request())).catch((e: unknown) => e)
    expect(refusal).toMatchObject({ code: 'provider_error', retryable: false })

    const overloaded = await drain(adapter(stub(() => apiError(529, 'overloaded_error')).fetch).streamJson(request())).catch((e: unknown) => e)
    expect(overloaded).toBeInstanceOf(ModelError)
    expect(overloaded).toMatchObject({ code: 'provider_error', retryable: true })
    expect(String((overloaded as Error).message)).not.toContain(KEY)
  })

  it('attaches what a stream used to the error when it breaks part way', async () => {
    // The input tokens come with message_start; the 38 characters of output count as about 10 tokens.
    const broken = () => {
      const text = sse(['{"nodes":[{"key":"k1",', '"title":"Cells"}']).text()
      return text.then((body) => {
        const cut = body.slice(0, body.indexOf('event: content_block_stop'))
        const error = { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }
        return new Response(`${cut}event: error\ndata: ${JSON.stringify(error)}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      })
    }
    const body = await broken()
    const err = await drain(adapter(stub(() => body).fetch).streamJson(request())).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ModelError)
    expect(usageOfError(err)).toMatchObject({ model: 'claude-opus-5-5', tokensIn: 1000, tokensOut: 10 })
    expect(usageOfError(err)?.costUsd).toBeGreaterThan(0)
  })

  it('prices known models, counts cache tokens as input, and leaves unknown models unpriced', () => {
    expect(usageOf('claude-sonnet-5-5', { input_tokens: 1_000_000, output_tokens: 100_000 }).costUsd).toBeCloseTo(3)
    const cached = usageOf('claude-opus-5-5', { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000 })
    expect(cached.tokensIn).toBe(2_000_000)
    expect(cached.costUsd).toBeCloseTo(4 * 1.25 + 0.2)
    expect(usageOf('claude-haiku-5-5', { input_tokens: 200_000, output_tokens: 0 }).costUsd).toBeCloseTo(0.1)
    expect(usageOf('some-new-model', { input_tokens: 10, output_tokens: 10 })).not.toHaveProperty('costUsd')
  })
})

describe('AnthropicAdapter with images (C2.4)', () => {
  const image = { mediaType: 'image/png' as const, data: TINY_PNG_BASE64 }
  const withImage = (images = [image], content = 'Material: the image above.') => ({
    ...request(),
    task: 'read_image',
    messages: [{ role: 'user' as const, content, images }],
  })
  const imageBlock = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: TINY_PNG_BASE64 } }

  it('says it reads images', () => {
    expect(adapter(stub(() => message('{}')).fetch).vision).toBe(true)
  })

  it('sends each image as a base64 block before the turn text, in generate and in streamJson', async () => {
    const one = stub(() => message(JSON.stringify(expand)))
    await adapter(one.fetch).generate(withImage())
    expect(one.calls[0].body.messages).toEqual([{ role: 'user', content: [imageBlock, { type: 'text', text: 'Material: the image above.' }] }])

    const streamed = stub(() => sse([JSON.stringify(expand)]))
    await drain(adapter(streamed.fetch).streamJson(withImage([image, image])))
    expect(streamed.calls[0].body.messages).toEqual([{ role: 'user', content: [imageBlock, imageBlock, { type: 'text', text: 'Material: the image above.' }] }])
  })

  it('leaves out an empty text block, which the API refuses, and keeps text-only turns as plain strings', async () => {
    const { fetch, calls } = stub(() => message(JSON.stringify(expand)))
    await adapter(fetch).generate({ ...withImage([image], ''), messages: [{ role: 'user', content: 'Before' }, { role: 'assistant', content: 'Ok' }, { role: 'user', content: '', images: [image] }] })
    expect(calls[0].body.messages).toEqual([
      { role: 'user', content: 'Before' },
      { role: 'assistant', content: 'Ok' },
      { role: 'user', content: [imageBlock] },
    ])
  })

  it('refuses an image over the limits as input_unreadable before anything is sent', async () => {
    const tooWide = { mediaType: 'image/png' as const, data: Buffer.from(png(8001, 600)).toString('base64') }
    const tooMany = Array.from({ length: 21 }, () => image)
    for (const images of [[tooWide], tooMany]) {
      const { fetch, calls } = stub(() => message(JSON.stringify(expand)))
      const err = await adapter(fetch).generate(withImage(images)).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(ModelError)
      expect(err).toMatchObject({ code: 'input_unreadable', retryable: false })
      const streamErr = await drain(adapter(fetch).streamJson(withImage(images))).catch((e: unknown) => e)
      expect(streamErr).toMatchObject({ code: 'input_unreadable', retryable: false })
      expect(calls).toHaveLength(0)
    }
  })
})
