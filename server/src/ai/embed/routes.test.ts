import { describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { RelatedNodesResponse } from '../../../../src/shared/ai'
import { node } from '../../../../src/shared/fixtures/sampleBoard'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { requireUser, type AuthEnv } from '../../auth'
import { HttpError, toHttpError } from '../../errors'
import { FakeModelAdapter } from '../fakeModel'
import { MemoryAiPorts } from '../memoryPorts'
import { ModelError } from '../model'
import { createAiRoutes } from '../routes'
import type { EmbedderSource } from './config'
import { FakeEmbedder } from './fake'
import { EmbeddingCache } from './vectors'

const board: BoardSnapshot = {
  clusters: [],
  nodes: [
    node('n1', null, { title: 'Wave interference', content: 'Two waves overlap and add up.' }),
    node('n2', null, { title: 'Interference patterns', content: 'Bright and dark fringes.' }),
    node('n3', null, { title: 'Interferensi gelombang' }),
    node('n4', null, { title: 'Tax accounting' }),
    node('n5', null, { title: 'Diffraction' }),
  ],
  edges: [{ id: 'e1', from: 'n5', to: 'n1', label: 'example of' }],
}

// By title: n3 is n1 in Indonesian, which shared words can't see.
const VECTORS: Record<string, number[]> = {
  'Wave interference\nTwo waves overlap and add up.': [1, 0, 0],
  'Interference patterns\nBright and dark fringes.': [0.8, 0.6, 0],
  'Interferensi gelombang': [0.99, 0.1, 0],
  'Tax accounting': [0, 0, 1],
  Diffraction: [0.9, 0.4, 0],
}

const scripted = (options: ConstructorParameters<typeof FakeEmbedder>[0] = {}) => new FakeEmbedder({ dimensions: 3, vectorFor: (t) => VECTORS[t], ...options })
const always = (embedder: FakeEmbedder | null): EmbedderSource => ({ forCaller: async () => embedder })

function setup(embeddings: EmbedderSource | null, extra: { cache?: EmbeddingCache } = {}) {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: board, members: { owner: 'owner', viewer: 'viewer' } })
  ports.addBoard('b2', { snapshot: board, members: { someone: 'owner' } })
  const logError = vi.fn()
  const verify = async (token: string) => {
    if (token === 'bad') throw new HttpError('unauthorized', 'invalid access token')
    return { id: token, email: null, token }
  }
  const app = new Hono<AuthEnv>()
  app.use('/ai/*', requireUser(verify))
  app.route('/ai', createAiRoutes(ports, { model: new FakeModelAdapter(), embeddings, embeddingCache: extra.cache, logError }))
  app.onError((err, c) => {
    const known = toHttpError(err)
    if (!known) throw err
    return c.json(known.toBody(), known.status)
  })
  const get = (path: string, user: string | null = 'owner') =>
    app.request(`/ai/boards/${path}`, { headers: user ? { Authorization: `Bearer ${user}` } : {} })
  return { get, logError }
}

describe('GET /ai/boards/:boardId/nodes/:nodeId/related', () => {
  it('ranks related nodes by meaning, without the node itself or linked nodes', async () => {
    const { get } = setup(always(scripted()))
    const res = await get('b1/nodes/n1/related')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = (await res.json()) as RelatedNodesResponse
    expect(body.method).toBe('embeddings')
    expect(body.nodeId).toBe('n1')
    expect(body.related.map((r) => r.nodeId)).toEqual(['n3', 'n2'])
    expect(body.related[0].score).toBeCloseTo(0.995, 3)
  })

  it('needs sign-in', async () => {
    const { get } = setup(always(scripted()))
    expect((await get('b1/nodes/n1/related', null)).status).toBe(401)
    expect((await get('b1/nodes/n1/related', 'bad')).status).toBe(401)
  })

  it('lets a viewer read, and hides a board from non-members as a 404', async () => {
    const { get } = setup(always(scripted()))
    expect((await get('b1/nodes/n1/related', 'viewer')).status).toBe(200)
    const res = await get('b2/nodes/n1/related')
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ kind: 'api_error', code: 'not_found' })
  })

  it('answers 404 for a node not on the board and an over-long board id', async () => {
    const { get } = setup(always(scripted()))
    const res = await get('b1/nodes/nope/related')
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ code: 'not_found', message: 'node nope not found' })
    expect((await get(`${'x'.repeat(101)}/nodes/n1/related`)).status).toBe(404)
  })

  it('takes a limit from 1 to 20', async () => {
    const { get } = setup(always(scripted()))
    const body = (await (await get('b1/nodes/n1/related?limit=1')).json()) as RelatedNodesResponse
    expect(body.related.map((r) => r.nodeId)).toEqual(['n3'])
    for (const bad of ['0', '21', 'two', '1.5']) {
      const res = await get(`b1/nodes/n1/related?limit=${bad}`)
      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ code: 'invalid_input' })
    }
  })

  it('answers by shared words when embeddings are off on the server or for the caller', async () => {
    for (const source of [null, always(null)]) {
      const { get } = setup(source)
      const body = (await (await get('b1/nodes/n1/related')).json()) as RelatedNodesResponse
      // Without meaning, the Indonesian title is no longer found.
      expect(body).toEqual({ nodeId: 'n1', related: [expect.objectContaining({ nodeId: 'n2' })], method: 'keywords' })
    }
  })

  it('falls back to shared words when the provider fails, and logs it', async () => {
    const { get, logError } = setup(always(scripted({ fail: () => new ModelError('provider_auth', 'The embedding provider rejected the API key.') })))
    const res = await get('b1/nodes/n1/related')
    expect(res.status).toBe(200)
    expect(((await res.json()) as RelatedNodesResponse).method).toBe('keywords')
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('related nodes'), expect.any(ModelError))
  })

  it('keeps vectors between requests', async () => {
    const embedder = scripted()
    const { get } = setup(always(embedder), { cache: new EmbeddingCache() })
    await get('b1/nodes/n1/related')
    await get('b1/nodes/n2/related')
    expect(embedder.calls).toHaveLength(1)
  })

  it('reads AI_EMBEDDING_MODEL when no source is given (unset here: keywords)', async () => {
    const ports = new MemoryAiPorts()
    ports.addBoard('b1', { snapshot: board, members: { owner: 'owner' } })
    const app = new Hono<AuthEnv>()
    app.use('*', async (c, next) => {
      c.set('user', { id: 'owner', email: null, token: 't' })
      await next()
    })
    const saved = process.env.AI_EMBEDDING_MODEL
    delete process.env.AI_EMBEDDING_MODEL
    try {
      app.route('/ai', createAiRoutes(ports, { model: new FakeModelAdapter() }))
    } finally {
      if (saved !== undefined) process.env.AI_EMBEDDING_MODEL = saved
    }
    const body = (await (await app.request('/ai/boards/b1/nodes/n1/related')).json()) as RelatedNodesResponse
    expect(body.method).toBe('keywords')
  })
})
