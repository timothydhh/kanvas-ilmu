import { describe, expect, it } from 'vitest'
import { ModelError, usageOfError } from '../model'
import { embeddingUsage, OpenAiEmbedder } from './openai'

const KEY = 'sk-proj-embed-secret'

interface Sent {
  url: string
  headers: Record<string, string>
  body: { model: string; input: string[]; dimensions?: number; encoding_format?: string }
}

/** A fetch that answers every call with `reply` and records what was sent. */
function stub(reply: (sent: Sent, call: number) => Response) {
  const calls: Sent[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    const sent = { url: String(input), headers, body: JSON.parse(String(init?.body ?? '{}')) as Sent['body'] }
    calls.push(sent)
    init?.signal?.throwIfAborted()
    return reply(sent, calls.length)
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

/** float32 vectors as base64, the encoding the SDK asks for by default. */
const base64 = (v: number[]) => Buffer.from(new Float32Array(v).buffer).toString('base64')

/** An answer with vector [i, length of text, 0, ...] for each input, `dims` long, 10 tokens a text. */
function answer(sent: Sent, dims = 4, model = sent.body.model) {
  const data = sent.body.input.map((text, index) => {
    const v = new Array<number>(dims).fill(0)
    v[0] = index
    v[1] = text.length
    return { object: 'embedding', index, embedding: sent.body.encoding_format === 'base64' ? base64(v) : v }
  })
  // Out of order on purpose: the index says where each vector goes.
  return Response.json({ object: 'list', model, data: data.reverse(), usage: { prompt_tokens: 10 * data.length, total_tokens: 10 * data.length } })
}

function apiError(status: number, code: string) {
  return Response.json({ error: { type: code, code, message: `upstream says ${code} for ${KEY}`, param: null } }, { status })
}

const embedder = (fetch: typeof globalThis.fetch, extra: Partial<ConstructorParameters<typeof OpenAiEmbedder>[0]> = {}) =>
  new OpenAiEmbedder({ apiKey: KEY, model: 'text-embedding-3-small', dimensions: 4, fetch, maxRetries: 0, ...extra })

describe('OpenAiEmbedder', () => {
  it('posts the texts to /embeddings with the key, model and shortened length, and returns vectors in input order', async () => {
    const { fetch, calls } = stub((sent) => answer(sent))
    const res = await embedder(fetch).embed(['Fotosintesis', 'Light reactions'])

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.openai.com/v1/embeddings')
    expect(calls[0].headers.authorization).toBe(`Bearer ${KEY}`)
    expect(calls[0].body).toEqual({ model: 'text-embedding-3-small', input: ['Fotosintesis', 'Light reactions'], dimensions: 4, encoding_format: 'base64' })
    expect(res.vectors.map((v) => [...v])).toEqual([
      [0, 12, 0, 0],
      [1, 15, 0, 0],
    ])
    expect(res.vectors[0]).toBeInstanceOf(Float32Array)
  })

  it("leaves `dimensions` out at the model's own length, which older models reject", async () => {
    const { fetch, calls } = stub((sent) => answer(sent, 1536))
    const e = new OpenAiEmbedder({ apiKey: KEY, model: 'text-embedding-3-small', fetch, maxRetries: 0 })
    expect(e.dimensions).toBe(1536)
    await e.embed(['x'])
    expect(calls[0].body).not.toHaveProperty('dimensions')
    expect(new OpenAiEmbedder({ apiKey: KEY, model: 'text-embedding-3-large' }).dimensions).toBe(3072)
  })

  it('needs a length for a model it does not know', () => {
    expect(() => new OpenAiEmbedder({ apiKey: KEY, model: 'text-embedding-9' })).toThrow(/dimensions/)
    expect(new OpenAiEmbedder({ apiKey: KEY, model: 'text-embedding-9', dimensions: 256 }).dimensions).toBe(256)
  })

  it('splits large inputs into batches by count and by characters, and adds up their usage and cost', async () => {
    const { fetch, calls } = stub((sent) => answer(sent))
    const texts = ['a', 'b', 'c', 'd', 'e'.repeat(50), 'f']
    const res = await embedder(fetch, { maxBatchTexts: 2, maxBatchChars: 60 }).embed(texts)

    expect(calls.map((c) => c.body.input)).toEqual([['a', 'b'], ['c', 'd'], ['e'.repeat(50), 'f']])
    expect(res.vectors.map((v) => v[1])).toEqual([1, 1, 1, 1, 50, 1])
    expect(res.usage).toMatchObject({ model: 'text-embedding-3-small', tokensIn: 60, tokensOut: 0 })
    expect(res.usage.costUsd).toBeCloseTo((60 * 0.02) / 1_000_000, 12)
  })

  it('sends no blank text (the API rejects them) and gives it a zero vector', async () => {
    const { fetch, calls } = stub((sent) => answer(sent))
    const res = await embedder(fetch).embed(['', 'Optik', '   '])
    expect(calls[0].body.input).toEqual(['Optik'])
    expect(res.vectors.map((v) => [...v])).toEqual([
      [0, 0, 0, 0],
      [0, 5, 0, 0],
      [0, 0, 0, 0],
    ])

    const none = stub((sent) => answer(sent))
    expect((await embedder(none.fetch).embed(['', ' '])).usage).toEqual({ model: 'text-embedding-3-small', tokensIn: 0, tokensOut: 0, costUsd: 0 })
    expect(none.calls).toHaveLength(0)
  })

  it('cuts a very long text before sending it', async () => {
    const { fetch, calls } = stub((sent) => answer(sent))
    await embedder(fetch).embed(['x'.repeat(10_000)])
    expect(calls[0].body.input[0]).toHaveLength(4000)
  })

  it('prices each model from the list and leaves unknown ones without a cost', () => {
    expect(embeddingUsage('text-embedding-3-large', 1_000_000)).toEqual({ model: 'text-embedding-3-large', tokensIn: 1_000_000, tokensOut: 0, costUsd: 0.13 })
    expect(embeddingUsage('text-embedding-3-small', 500_000).costUsd).toBeCloseTo(0.01)
    expect(embeddingUsage('text-embedding-9', 100)).toEqual({ model: 'text-embedding-9', tokensIn: 100, tokensOut: 0 })
  })

  it.each([
    [401, 'invalid_api_key', 'provider_auth', true],
    [403, 'forbidden', 'provider_auth', true],
    [429, 'rate_limit_exceeded', 'provider_error', true],
    [500, 'server_error', 'provider_error', true],
    [400, 'invalid_request_error', 'provider_error', false],
  ])('maps HTTP %i to %s without echoing the key', async (status, code, expected, retryable) => {
    const { fetch } = stub(() => apiError(status, code))
    const err = await embedder(fetch)
      .embed(['x'])
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ModelError)
    expect(err).toMatchObject({ code: expected, retryable: expected === 'provider_auth' ? false : retryable })
    expect((err as Error).message).not.toContain(KEY)
    expect((err as Error).message).not.toContain('upstream')
  })

  it('keeps what earlier batches cost when a later one fails', async () => {
    const { fetch } = stub((sent, call) => (call === 1 ? answer(sent) : apiError(500, 'server_error')))
    const err = await embedder(fetch, { maxBatchTexts: 1 })
      .embed(['a', 'b'])
      .catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'provider_error' })
    expect(usageOfError(err)).toMatchObject({ tokensIn: 10 })
  })

  it('refuses vectors that do not fit the request', async () => {
    const short = stub((sent) => answer(sent, 3))
    await expect(embedder(short.fetch).embed(['x'])).rejects.toMatchObject({ code: 'invalid_output' })
    const missing = stub(() => Response.json({ object: 'list', model: 'text-embedding-3-small', data: [], usage: { prompt_tokens: 1, total_tokens: 1 } }))
    await expect(embedder(missing.fetch).embed(['x'])).rejects.toMatchObject({ code: 'invalid_output' })
  })

  it('lets an abort through unchanged', async () => {
    const { fetch } = stub((sent) => answer(sent))
    const controller = new AbortController()
    controller.abort()
    const err = await embedder(fetch)
      .embed(['x'], controller.signal)
      .catch((e: unknown) => e)
    expect(err).not.toBeInstanceOf(ModelError)
  })
})
