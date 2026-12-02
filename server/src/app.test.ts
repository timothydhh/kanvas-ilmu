import { describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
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
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'invalid_input' })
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
