import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { MAX_API_KEY_LENGTH, type AiKeyTestResult } from '../../../src/shared/ai'
import { createApp } from '../app'
import type { VerifyToken } from '../auth'
import { loadConfig } from '../config'
import { createTestDb, type TestDb } from '../db/testDb'
import { HttpError } from '../errors'
import { memoryStorage } from '../files/storage'
import { FakeModelAdapter } from './fakeModel'
import { DEFAULT_ADAPTERS, DEFAULT_KEY_CHECKERS } from './gateway'
import type { KeyChecker, KeyCheckOptions } from './keyCheck'
import { MemoryAiPorts } from './memoryPorts'
import { checkAnthropicKey } from './providers/anthropic'
import { checkOpenAiKey } from './providers/openai'
import { createAiRoutes, type AiEnv } from './routes'

// C2.1: POST /ai/keys/test, where `ai.testKey` checks a BYOK key before it is saved.

const KEY = 'sk-test-secret-0123456789'

interface Sent {
  method: string
  url: string
  headers: Record<string, string>
}

/** A fetch that answers every call with `reply` and records what was sent. */
function stub(reply: (sent: Sent) => Response | Promise<Response>) {
  const calls: Sent[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const sent = { method: init?.method ?? 'GET', url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()) }
    calls.push(sent)
    init?.signal?.throwIfAborted()
    return reply(sent)
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

/** A fetch that never answers, until the SDK gives up on it. */
const hanging = (async (_input: string | URL | Request, init?: RequestInit) =>
  new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }))) as typeof globalThis.fetch

/** What differs between providers: their checker, their URLs and their bodies. */
const PROVIDERS = [
  {
    name: 'Anthropic',
    check: checkAnthropicKey,
    model: 'claude-opus-5-5',
    listUrl: /\/v1\/models\?limit=1$/,
    modelUrl: /\/v1\/models\/claude-opus-5-5$/,
    list: () => Response.json({ data: [modelInfo('claude-opus-5-5')], has_more: true, first_id: 'claude-opus-5-5', last_id: 'claude-opus-5-5' }),
    entry: (lifecycle = 'active') => Response.json(modelInfo('claude-opus-5-5', lifecycle)),
    error: (status: number, type: string) => Response.json({ type: 'error', error: { type, message: `upstream says ${type} for ${KEY}` } }, { status }),
    errors: [
      [401, 'authentication_error'],
      [403, 'permission_error'],
      [429, 'rate_limit_error'],
      [529, 'overloaded_error'],
      [500, 'api_error'],
    ],
  },
  {
    name: 'OpenAI',
    check: checkOpenAiKey,
    model: 'gpt-6.2-sol',
    listUrl: /\/v1\/models$/,
    modelUrl: /\/v1\/models\/gpt-6\.2-sol$/,
    list: () => Response.json({ object: 'list', data: [{ id: 'gpt-6.2-sol', object: 'model', created: 0, owned_by: 'openai' }] }),
    entry: () => Response.json({ id: 'gpt-6.2-sol', object: 'model', created: 0, owned_by: 'openai' }),
    error: (status: number, code: string) => Response.json({ error: { type: code, code, message: `upstream says ${code} for ${KEY}`, param: null } }, { status }),
    errors: [
      [401, 'invalid_api_key'],
      [403, 'permission_denied'],
      [429, 'rate_limit_exceeded'],
      [503, 'service_unavailable'],
      [500, 'server_error'],
    ],
  },
] as const

function modelInfo(id: string, lifecycle = 'active') {
  return { id, type: 'model', display_name: id, created_at: '2026-01-01T00:00:00Z', capabilities: null, deprecated_at: null, lifecycle, line: null, max_input_tokens: null, max_tokens: null, retires_at: null }
}

const expectNoKey = (value: unknown) => expect(JSON.stringify(value)).not.toContain(KEY)

describe.each(PROVIDERS)('$name key check', (p) => {
  it('lists models with the key, once, and answers ok', async () => {
    const { fetch, calls } = stub(() => p.list())
    expect(await p.check(KEY, { fetch })).toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('GET')
    expect(calls[0].url).toMatch(p.listUrl)
    expect(Object.values(calls[0].headers).some((v) => v.includes(KEY))).toBe(true)
  })

  it("looks up the model when one is given, and answers model_unavailable when the key can't use it", async () => {
    const found = stub(() => p.entry())
    expect(await p.check(KEY, { model: p.model, fetch: found.fetch })).toEqual({ ok: true })
    expect(found.calls.map((c) => c.url)).toEqual([expect.stringMatching(p.modelUrl)])

    const missing = await p.check(KEY, { model: p.model, fetch: stub(() => p.error(404, 'not_found_error')).fetch })
    expect(missing).toMatchObject({ ok: false, code: 'model_unavailable', retryable: false })
    expectNoKey(missing)
  })

  it('answers provider_auth for a rejected key and provider_error when the provider is down, never echoing the key', async () => {
    for (const [status, type] of p.errors) {
      const { fetch, calls } = stub(() => p.error(status, type))
      for (const model of [undefined, p.model]) {
        const result = await p.check(KEY, { model, fetch })
        const want = status === 401 || status === 403 ? { code: 'provider_auth', retryable: false } : { code: 'provider_error', retryable: true }
        expect(result, `${status}`).toMatchObject({ ok: false, ...want })
        expectNoKey(result)
      }
      // No retries: the user is waiting, and trying again is one click.
      expect(calls).toHaveLength(2)
    }
  })

  it('treats a 404 without a model as the provider failing, not a missing model', async () => {
    const result = await p.check(KEY, { fetch: stub(() => p.error(404, 'not_found_error')).fetch })
    expect(result).toMatchObject({ ok: false, code: 'provider_error', retryable: false })
  })

  it('answers provider_error when the provider is unreachable or too slow', async () => {
    const offline = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof globalThis.fetch
    expect(await p.check(KEY, { fetch: offline })).toMatchObject({ ok: false, code: 'provider_error', retryable: true })
    expect(await p.check(KEY, { fetch: hanging, timeoutMs: 20 })).toMatchObject({ ok: false, code: 'provider_error', message: expect.stringMatching(/in time/), retryable: true })
  })

  it('rejects on an abort, since nobody is waiting for the answer', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(p.check(KEY, { fetch: stub(() => p.list()).fetch, signal: controller.signal })).rejects.toBeDefined()
  })
})

describe('Anthropic key check', () => {
  it('answers model_unavailable for a retired model', async () => {
    const p = PROVIDERS[0]
    expect(await checkAnthropicKey(KEY, { model: p.model, fetch: stub(() => p.entry('retired')).fetch })).toMatchObject({ code: 'model_unavailable' })
    expect(await checkAnthropicKey(KEY, { model: p.model, fetch: stub(() => p.entry('deprecated')).fetch })).toEqual({ ok: true })
  })
})

describe('key checker registry', () => {
  it('has a checker for every provider with an adapter', () => {
    expect(Object.keys(DEFAULT_KEY_CHECKERS).sort()).toEqual(Object.keys(DEFAULT_ADAPTERS).sort())
  })
})

// ---------------------------------------------------------------- the route

function setup(keyCheckers: Partial<Record<string, KeyChecker>>) {
  const logError = vi.fn()
  const app = new Hono<AiEnv>()
  app.use('*', async (c, next) => {
    c.set('user', { id: 'u-owner' })
    await next()
  })
  app.route('/ai', createAiRoutes(new MemoryAiPorts(), { model: new FakeModelAdapter(), keyCheckers, logError }))
  return { app, logError }
}

function post(app: Hono<AiEnv>, body: unknown, signal?: AbortSignal) {
  return app.request(
    new Request('http://localhost/ai/keys/test', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
      signal,
    }),
  )
}

/** A checker that answers `result` and records what it was asked. */
function recording(result: AiKeyTestResult = { ok: true }) {
  const calls: [string, KeyCheckOptions | undefined][] = []
  const check: KeyChecker = async (apiKey, options) => {
    calls.push([apiKey, options])
    return result
  }
  return { check, calls }
}

describe('POST /ai/keys/test', () => {
  it("passes the trimmed key and the model to the provider's checker and answers its result", async () => {
    const anthropic = recording()
    const openai = recording()
    const { app } = setup({ anthropic: anthropic.check, openai: openai.check })
    const res = await post(app, { provider: 'anthropic', apiKey: `  ${KEY}\n`, model: ' claude-opus-5-5 ' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(anthropic.calls).toEqual([[KEY, { model: 'claude-opus-5-5', signal: expect.any(AbortSignal) }]])
    expect(openai.calls).toEqual([])
  })

  it.each<AiKeyTestResult>([
    { ok: false, code: 'provider_auth', message: 'The AI provider rejected the API key.', retryable: false },
    { ok: false, code: 'model_unavailable', message: 'The key works, but this model is not available to it.', retryable: false },
    { ok: false, code: 'provider_error', message: 'The AI provider is rate limiting requests. Try again shortly.', retryable: true },
  ])('answers a failed check ($code) with 200, not an error', async (result) => {
    const { app } = setup({ openai: recording(result).check })
    const res = await post(app, { provider: 'openai', apiKey: KEY })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(result)
  })

  it('answers unsupported for a provider with no checker, without calling anything', async () => {
    const anthropic = recording()
    const { app } = setup({ anthropic: anthropic.check })
    const res = await post(app, { provider: 'gemini', apiKey: KEY })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: false, code: 'unsupported', message: 'Testing Gemini keys is not supported yet.', retryable: false })
    expect(anthropic.calls).toEqual([])
  })

  it.each([
    ['no key', { provider: 'anthropic' }],
    ['a blank key', { provider: 'anthropic', apiKey: '   ' }],
    ['a key that is too long', { provider: 'anthropic', apiKey: KEY.padEnd(MAX_API_KEY_LENGTH + 1, 'x') }],
    ['a space inside the key', { provider: 'anthropic', apiKey: `${KEY} ${KEY}` }],
    ['a line break inside the key', { provider: 'anthropic', apiKey: `${KEY}\r\nX-Evil: 1` }],
    ['a key that is not text', { provider: 'anthropic', apiKey: 42 }],
    ['an unknown provider', { provider: 'acme', apiKey: KEY }],
    ['an unknown field', { provider: 'anthropic', apiKey: KEY, secret: KEY }],
    ['a blank model', { provider: 'anthropic', apiKey: KEY, model: ' ' }],
    ['a model that is too long', { provider: 'anthropic', apiKey: KEY, model: 'm'.repeat(101) }],
    ['a body that is not JSON', `{"provider":"anthropic","apiKey":"${KEY}"`],
  ])('refuses %s with invalid_input, without echoing the key', async (_, body) => {
    const anthropic = recording()
    const { app } = setup({ anthropic: anthropic.check })
    const res = await post(app, body)
    expect(res.status).toBe(400)
    const text = await res.text()
    expect(JSON.parse(text)).toMatchObject({ kind: 'api_error', code: 'invalid_input' })
    expect(text).not.toContain(KEY)
    expect(anthropic.calls).toEqual([])
  })

  it('answers internal for a checker bug, and logs it with the key cut out', async () => {
    const { app, logError } = setup({
      anthropic: async (apiKey) => {
        throw new Error(`bad header Bearer ${apiKey}`)
      },
    })
    const res = await post(app, { provider: 'anthropic', apiKey: KEY })
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(JSON.parse(text)).toMatchObject({ code: 'internal', retryable: true })
    expect(text).not.toContain(KEY)
    expect(logError).toHaveBeenCalledWith('key test failed', 'Error: bad header Bearer [key]')
  })

  it('logs nothing when the user left before the answer', async () => {
    const controller = new AbortController()
    const { app, logError } = setup({
      anthropic: async () => {
        controller.abort()
        throw new DOMException('This operation was aborted', 'AbortError')
      },
    })
    await post(app, { provider: 'anthropic', apiKey: KEY }, controller.signal)
    expect(logError).not.toHaveBeenCalled()
  })

  it('never returns the key, from the request to the provider and back', async () => {
    const p = PROVIDERS[0]
    const { fetch, calls } = stub(() => p.error(401, 'authentication_error'))
    const { app } = setup({ anthropic: (apiKey, options) => checkAnthropicKey(apiKey, { ...options, fetch }) })
    const res = await post(app, { provider: 'anthropic', apiKey: KEY, model: p.model })
    expect(calls).toHaveLength(1)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({ ok: false, code: 'provider_auth', message: 'The AI provider rejected the API key.', retryable: false })
    expect(text).not.toContain(KEY)
  })
})

// ---------------------------------------------------------------- mounted in the app

describe('/ai/keys/test mounted in the app', () => {
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb()
  })
  const verifyToken: VerifyToken = async (token) => {
    if (token === 'nobody') throw new HttpError('unauthorized', 'invalid access token')
    return { id: token, email: null, token }
  }
  const request = (app: ReturnType<typeof createApp>, path: string, body: unknown, user?: string) =>
    app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${user}` } : {}) },
      body: JSON.stringify(body),
    })

  it('needs sign-in and is not counted against the AI quota', async () => {
    const app = createApp(loadConfig({ NODE_ENV: 'test', AI_QUOTA_MONTHLY_JOBS: '0' }), { verifyToken, sql: t.sql, storage: memoryStorage(), aiModel: new FakeModelAdapter() })
    const user = randomUUID()
    // Gemini has no checker, so nothing leaves the process.
    const keyTest = { provider: 'gemini', apiKey: KEY }

    expect((await request(app, '/ai/keys/test', keyTest)).status).toBe(401)
    // The allowance is used up: a job is refused...
    const job = { kind: 'expand_node', boardId: randomUUID(), baseVersion: 0, nodeId: 'n1', mode: 'deeper' }
    expect((await request(app, '/ai/jobs', job, user)).status).toBe(429)
    // ...but testing a key still answers.
    const res = await request(app, '/ai/keys/test', keyTest, user)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: false, code: 'unsupported' })
  })
})
