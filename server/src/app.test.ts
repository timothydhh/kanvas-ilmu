import { describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { createApp } from './app'
import { loadConfig } from './config'
import { HttpError } from './errors'

const config = loadConfig({ NODE_ENV: 'test', CORS_ORIGINS: 'http://localhost:5173,https://app.example.com', MAX_BODY_BYTES: '100' })

describe('config', () => {
  it('applies defaults', () => {
    const c = loadConfig({})
    expect(c.PORT).toBe(8787)
    expect(c.CORS_ORIGINS).toEqual(['http://localhost:5173'])
  })

  it('rejects bad values with a readable message', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/)
  })
})

describe('app', () => {
  it('GET /health returns ok', async () => {
    const res = await createApp(config).request('/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'ok', version: 'dev' })
    expect(res.headers.get('x-request-id')).toBeTruthy()
  })

  it('GET /health reports the deployed commit from GIT_SHA', async () => {
    const sha = '0123456789abcdef0123456789abcdef01234567'
    const res = await createApp(loadConfig({ NODE_ENV: 'test', GIT_SHA: sha })).request('/health')
    expect(await res.json()).toMatchObject({ status: 'ok', version: sha })
  })

  it('unknown routes return an ApiError body', async () => {
    const res = await createApp(config).request('/nope')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ kind: 'api_error', code: 'not_found', message: 'no route for GET /nope', retryable: false })
  })

  it('allows configured origins only', async () => {
    const app = createApp(config)
    const ok = await app.request('/health', { headers: { Origin: 'https://app.example.com' } })
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://app.example.com')
    const blocked = await app.request('/health', { headers: { Origin: 'https://evil.example.com' } })
    expect(blocked.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('rejects bodies over the limit', async () => {
    const app = createApp(config)
    app.post('/echo', async (c) => c.json(await c.req.json()))
    const res = await app.request('/echo', { method: 'POST', body: JSON.stringify({ x: 'a'.repeat(200) }), headers: { 'Content-Type': 'application/json' } })
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ code: 'invalid_input', retryable: false })
  })

  it('malformed JSON and framework errors are 4xx, not retryable 500s', async () => {
    const app = createApp(config)
    app.post('/echo', async (c) => c.json(await c.req.json()))
    app.get('/teapot', () => {
      throw new HTTPException(400, { message: 'bad thing' })
    })
    const bad = await app.request('/echo', { method: 'POST', body: '{not json', headers: { 'Content-Type': 'application/json' } })
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ kind: 'api_error', code: 'invalid_input', message: 'request body is not valid JSON', retryable: false })
    const t = await app.request('/teapot')
    expect(t.status).toBe(400)
    expect(await t.json()).toMatchObject({ code: 'invalid_input', message: 'bad thing', retryable: false })
  })

  it('validation errors are sent as batchErrors (C-2 ApiError)', async () => {
    const app = createApp(config)
    app.get('/bad-batch', () => {
      throw new HttpError('invalid_batch', 'batch failed validation', [{ code: 'missing_node', opIndex: 0, message: 'node x not found' }])
    })
    const res = await app.request('/bad-batch')
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      kind: 'api_error',
      code: 'invalid_batch',
      message: 'batch failed validation',
      retryable: false,
      batchErrors: [{ code: 'missing_node', opIndex: 0, message: 'node x not found' }],
    })
  })

  it('maps HttpError and hides unexpected errors', async () => {
    const app = createApp(config)
    app.get('/forbidden', () => {
      throw new HttpError('forbidden', 'viewers cannot edit')
    })
    app.get('/boom', () => {
      throw new Error('db password is hunter2')
    })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const f = await app.request('/forbidden')
    expect(f.status).toBe(403)
    expect(await f.json()).toEqual({ kind: 'api_error', code: 'forbidden', message: 'viewers cannot edit', retryable: false })

    const b = await app.request('/boom')
    expect(b.status).toBe(500)
    const body = await b.json()
    expect(body).toEqual({ kind: 'api_error', code: 'internal', message: 'something went wrong', retryable: true })
    expect(JSON.stringify(body)).not.toContain('hunter2')
    spy.mockRestore()
  })

  it('is a plain Hono app', () => {
    expect(createApp(config)).toBeInstanceOf(Hono)
  })
})
