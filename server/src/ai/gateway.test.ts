import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AiJobRequest } from '../../../src/shared/ai'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { HttpError } from '../errors'
import { FakeModelAdapter } from './fakeModel'
import { createModelRouter, DEFAULT_MODEL, gatewayConfigFromEnv, modelRefFor, NO_MODEL, parseModelRef, type AdapterFactory, type GatewayConfig } from './gateway'
import { MemoryAiPorts } from './memoryPorts'
import type { ModelAdapter, StructuredRequest } from './model'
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
    expect(gatewayConfigFromEnv({})).toEqual({ default: DEFAULT_MODEL, byKind: {}, platformKeys: {}, effort: 'medium', effortByTask: {}, checkModels: { anthropic: 'claude-haiku-5-5' } })
    const config = gatewayConfigFromEnv({
      AI_MODEL: 'anthropic:claude-sonnet-5-5',
      AI_MODEL_EXPAND_NODE: 'anthropic:claude-haiku-5-5',
      AI_EFFORT: 'high',
      AI_EFFORT_OUTLINE: 'low',
      ANTHROPIC_API_KEY: 'k1',
      OPENAI_API_KEY: 'k2',
    })
    expect(config).toEqual({
      default: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
      byKind: { expand_node: { provider: 'anthropic', model: 'claude-haiku-5-5' } },
      platformKeys: { anthropic: 'k1', openai: 'k2' },
      effort: 'high',
      effortByTask: { outline: 'low' },
      checkModels: { anthropic: 'claude-haiku-5-5' },
    })
    expect(gatewayConfigFromEnv({ AI_MODEL_CHECK: 'openai:gpt-mini' }).checkModels).toEqual({ anthropic: 'claude-haiku-5-5', openai: 'gpt-mini' })
    expect(gatewayConfigFromEnv({ AI_MODEL_CHECK: 'off' }).checkModels).toEqual({})
    expect(() => gatewayConfigFromEnv({ AI_MODEL_CHECK: 'haiku' })).toThrow()
    expect(() => gatewayConfigFromEnv({ AI_EFFORT: 'extreme' })).toThrow()
    expect(() => gatewayConfigFromEnv({ AI_EFFORT_FRIEND: 'quick' })).toThrow('AI_EFFORT_FRIEND must be one of low, medium, high, xhigh, max')
    expect(() => gatewayConfigFromEnv({ AI_MODEL_CHAT: 'claude' })).toThrow()
  })
})

describe('effort per task', () => {
  /** Adapters that record each call as task@effort, one per effort they were built with. */
  function effortRouter(effortByTask: GatewayConfig['effortByTask'], streams = true, vision = false) {
    const calls: string[] = []
    const built: ModelAdapter[] = []
    const factory: AdapterFactory = ({ model, effort }) => {
      const usage = { model, tokensIn: 0, tokensOut: 0 }
      const adapter: ModelAdapter = {
        provider: 'anthropic',
        model,
        ...(vision ? { vision: true } : {}),
        async generate<T>(r: StructuredRequest<T>) {
          calls.push(`${r.task}@${effort}`)
          return { output: {} as T, usage }
        },
        ...(streams
          ? {
              async *streamJson(r: StructuredRequest<unknown>) {
                calls.push(`${r.task}@${effort} streamed`)
                yield '{}'
                return { usage, complete: true }
              },
            }
          : {}),
      }
      built.push(adapter)
      return adapter
    }
    const config: GatewayConfig = { default: DEFAULT_MODEL, byKind: {}, platformKeys: { anthropic: 'k' }, effort: 'medium', effortByTask }
    return { router: createModelRouter({ config, keys: new MemoryAiPorts().keys, adapters: { anthropic: factory } }), calls, built }
  }
  const call = (task: string): StructuredRequest<unknown> => ({ task, system: 's', messages: [{ role: 'user', content: 'hi' }], schema: z.unknown() })

  it('sends each call to an adapter built with its task\'s effort, so one chat job can reply and draw at different efforts', async () => {
    const { router, calls, built } = effortRouter({ outline: 'low' })
    const adapter = await router.forJob(caller, mapJob)
    expect(adapter.model).toBe(DEFAULT_MODEL.model)
    await adapter.generate(call('friend'))
    await adapter.streamJson!(call('outline')).next()
    await adapter.streamJson!(call('outline')).next()
    await adapter.generate(call('expand'))
    expect(calls).toEqual(['friend@medium', 'outline@low streamed', 'outline@low streamed', 'expand@medium'])
    // The low-effort adapter is built once, when first needed.
    expect(built).toHaveLength(2)
  })

  it('returns the plain adapter when no task differs, and streams only when the adapter does', async () => {
    for (const same of [{}, { outline: 'medium' as const }]) {
      const { router, built } = effortRouter(same)
      expect(await router.forJob(caller, mapJob)).toBe(built[0])
    }
    const { router } = effortRouter({ outline: 'low' }, false)
    expect((await router.forJob(caller, mapJob)).streamJson).toBeUndefined()
  })

  it("keeps the adapter's vision, so an image is still read when tasks have their own effort", async () => {
    expect((await effortRouter({ outline: 'low' }, true, true).router.forJob(caller, mapJob)).vision).toBe(true)
    expect((await effortRouter({ outline: 'low' }).router.forJob(caller, mapJob)).vision).toBeUndefined()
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

describe('fact-check model', () => {
  const checks = { anthropic: 'claude-haiku-5-5' }

  it('gives a job a cheaper checker on the same key, built at low effort', async () => {
    const { router: r, built } = router({ checkModels: checks }, { u1: 'own-key' })
    const adapter = await r.forJob(caller, mapJob)
    expect(adapter.model).toBe('claude-opus-5-5')
    expect(adapter.checker?.model).toBe('claude-haiku-5-5')
    expect(built).toEqual([
      { model: 'claude-opus-5-5', apiKey: 'own-key' },
      { model: 'claude-haiku-5-5', apiKey: 'own-key' },
    ])
    // The wrapper still calls the job's model.
    const out = await adapter.generate({ task: 'friend', system: 's', messages: [{ role: 'user', content: 'hi' }], schema: z.unknown() })
    expect(out.usage.model).toBe('claude-opus-5-5')
  })

  it('checks a job that runs on the check model itself, so a Haiku-only server still fact-checks', async () => {
    const onHaiku = await router({ checkModels: checks, byKind: { expand_node: { provider: 'anthropic', model: 'claude-haiku-5-5' } } }).router.forJob(caller, expandJob)
    expect(onHaiku.model).toBe('claude-haiku-5-5')
    expect(onHaiku.checker?.model).toBe('claude-haiku-5-5')
  })

  it('gives none when the provider has no check model', async () => {
    expect((await router({ checkModels: {} }).router.forJob(caller, mapJob)).checker).toBeUndefined()
    expect((await router().router.forJob(caller, mapJob)).checker).toBeUndefined()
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
