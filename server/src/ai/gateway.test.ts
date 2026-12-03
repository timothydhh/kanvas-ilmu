import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { AiJobRequest } from '../../../src/shared/ai'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { HttpError } from '../errors'
import { FakeModelAdapter } from './fakeModel'
import { createModelRouter, DEFAULT_MODEL, gatewayConfigFromEnv, modelRefFor, NO_MODEL, parseModelRef, type AdapterFactory, type GatewayConfig } from './gateway'
import { MemoryAiPorts } from './memoryPorts'
import { createAiRoutes, type AiEnv } from './routes'

const caller = { id: 'u1' }
const mapJob: AiJobRequest = { kind: 'generate_map', boardId: 'b1', baseVersion: 0, input: { kind: 'topic', topic: 'Cells' } }
const expandJob: AiJobRequest = { kind: 'expand_node', boardId: 'b1', baseVersion: 0, nodeId: 'n1', mode: 'deeper' }

/** Records which model and key each adapter was built with. */
function recordingFactory() {
  const built: { model: string; apiKey: string }[] = []
  const factory: AdapterFactory = ({ model, apiKey }) => {
    built.push({ model, apiKey })
    return new FakeModelAdapter({ model })
  }
  return { factory, built }
}

function router(config: Partial<GatewayConfig> = {}, ownKeys: Record<string, string> = {}) {
  const ports = new MemoryAiPorts()
  for (const [user, key] of Object.entries(ownKeys)) ports.setProviderKey(user, 'anthropic', key)
  const { factory, built } = recordingFactory()
  const full: GatewayConfig = { default: DEFAULT_MODEL, byKind: {}, platformKeys: { anthropic: 'platform-key' }, effort: 'medium', ...config }
  return { router: createModelRouter({ config: full, keys: ports.keys, adapters: { anthropic: factory } }), built }
}

const rejection = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as HttpError)

describe('gateway config', () => {
  it('parses provider:model, keeping colons inside the model id', () => {
    expect(parseModelRef('anthropic:claude-opus-5-5')).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5' })
    expect(parseModelRef('openrouter:meta/llama:free')).toEqual({ provider: 'openrouter', model: 'meta/llama:free' })
    for (const bad of ['claude-opus-5-5', 'acme:model', 'anthropic:', ':model']) expect(() => parseModelRef(bad)).toThrow()
  })

  it('reads models, keys and effort from env, with Opus 5.5 at medium effort as the default', () => {
    expect(gatewayConfigFromEnv({})).toEqual({ default: DEFAULT_MODEL, byKind: {}, platformKeys: {}, effort: 'medium' })
    const config = gatewayConfigFromEnv({
      AI_MODEL: 'anthropic:claude-sonnet-5-5',
      AI_MODEL_EXPAND_NODE: 'anthropic:claude-haiku-5-5',
      AI_EFFORT: 'high',
      ANTHROPIC_API_KEY: 'k1',
      OPENAI_API_KEY: 'k2',
    })
    expect(config).toEqual({
      default: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
      byKind: { expand_node: { provider: 'anthropic', model: 'claude-haiku-5-5' } },
      platformKeys: { anthropic: 'k1', openai: 'k2' },
      effort: 'high',
    })
    expect(() => gatewayConfigFromEnv({ AI_EFFORT: 'extreme' })).toThrow()
    expect(() => gatewayConfigFromEnv({ AI_MODEL_CHAT: 'claude' })).toThrow()
  })
})

describe('modelRefFor', () => {
  const config: GatewayConfig = { default: DEFAULT_MODEL, byKind: { expand_node: { provider: 'openai', model: 'm' } }, platformKeys: {}, effort: 'low' }

  it('takes the picked model, else the one set for the kind, else the default; none for a Markdown import', () => {
    const picked = { provider: 'gemini' as const, model: 'g' }
    expect(modelRefFor(config, { kind: 'expand_node', model: picked })).toEqual(picked)
    expect(modelRefFor(config, { kind: 'expand_node' })).toEqual({ provider: 'openai', model: 'm' })
    expect(modelRefFor(config, { kind: 'chat' })).toEqual(DEFAULT_MODEL)
    expect(modelRefFor(config, { kind: 'import_markdown', model: picked })).toBeNull()
  })
})

describe('model router', () => {
  it('uses the default model on the platform key, and a per-kind model when set', async () => {
    const { router: r, built } = router({ byKind: { expand_node: { provider: 'anthropic', model: 'claude-haiku-5-5' } } })
    expect((await r.forJob(caller, mapJob)).model).toBe('claude-opus-5-5')
    expect((await r.forJob(caller, expandJob)).model).toBe('claude-haiku-5-5')
    expect(built).toEqual([
      { model: 'claude-opus-5-5', apiKey: 'platform-key' },
      { model: 'claude-haiku-5-5', apiKey: 'platform-key' },
    ])
  })

  it("prefers the caller's own key", async () => {
    const { router: r, built } = router({}, { u1: 'own-key' })
    await r.forJob(caller, mapJob)
    expect(built[0].apiKey).toBe('own-key')
  })

  it('lets a caller pick any model on their own key, but only configured ones on the platform key', async () => {
    const pick: AiJobRequest = { ...mapJob, model: { provider: 'anthropic', model: 'claude-fable-5-2' } }
    const denied = await rejection(router().router.forJob(caller, pick))
    expect(denied).toMatchObject({ code: 'forbidden', status: 403 })

    const own = router({}, { u1: 'own-key' })
    expect((await own.router.forJob(caller, pick)).model).toBe('claude-fable-5-2')

    const configured = router()
    const same: AiJobRequest = { ...mapJob, model: { provider: 'anthropic', model: 'claude-opus-5-5' } }
    expect((await configured.router.forJob(caller, same)).model).toBe('claude-opus-5-5')
  })

  it('answers with an HTTP error when no key or no adapter is available', async () => {
    expect(await rejection(router({ platformKeys: {} }).router.forJob(caller, mapJob))).toMatchObject({ code: 'internal' })
    const openai: AiJobRequest = { ...mapJob, model: { provider: 'openai', model: 'gpt-x' } }
    expect(await rejection(router().router.forJob(caller, openai))).toMatchObject({ code: 'invalid_input' })
  })

  it('needs no model or key for a Markdown import', async () => {
    const { router: r, built } = router({ platformKeys: {} })
    expect(await r.forJob(caller, { kind: 'import_markdown', boardId: 'b1', baseVersion: 0, markdown: '# A' })).toBe(NO_MODEL)
    expect(built).toEqual([])
  })
})

describe('routes with a router', () => {
  function app(config: Partial<GatewayConfig>) {
    const ports = new MemoryAiPorts()
    ports.addBoard('b1', { snapshot: sampleBoard, version: 2, members: { u1: 'owner' } })
    const { factory, built } = recordingFactory()
    const full: GatewayConfig = { default: DEFAULT_MODEL, byKind: {}, platformKeys: {}, effort: 'medium', ...config }
    const models = createModelRouter({ config: full, keys: ports.keys, adapters: { anthropic: factory } })
    const hono = new Hono<AiEnv>()
    hono.use('*', async (c, next) => {
      c.set('user', { id: 'u1' })
      await next()
    })
    hono.route('/ai', createAiRoutes(ports, { model: models }))
    const post = (body: unknown) => hono.request('/ai/jobs', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
    return { post, built }
  }

  it('streams with the routed model and records it on the job', async () => {
    const { post, built } = app({ platformKeys: { anthropic: 'platform-key' } })
    const res = await post({ ...mapJob, baseVersion: 2 })
    expect(res.status).toBe(200)
    const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.at(-1).type).toBe('done')
    expect(built).toEqual([{ model: 'claude-opus-5-5', apiKey: 'platform-key' }])
  })

  it('fails before the stream starts when the server has no key', async () => {
    const { post } = app({})
    const res = await post({ ...mapJob, baseVersion: 2 })
    expect(res.status).toBe(500)
    expect(await res.json()).toMatchObject({ kind: 'api_error', code: 'internal' })
  })
})
