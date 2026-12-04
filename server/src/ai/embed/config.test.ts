import { describe, expect, it } from 'vitest'
import { MemoryAiPorts } from '../memoryPorts'
import { createEmbedderSource, embedderSourceFromEnv, embeddingConfigFromEnv, type EmbedderFactory } from './config'
import { FakeEmbedder } from './fake'
import { OpenAiEmbedder } from './openai'

describe('embeddingConfigFromEnv', () => {
  it('is off without AI_EMBEDDING_MODEL', () => {
    expect(embeddingConfigFromEnv({})).toBeNull()
    expect(embeddingConfigFromEnv({ AI_EMBEDDING_MODEL: ' ', OPENAI_API_KEY: 'sk' })).toBeNull()
  })

  it('reads the model, an optional length and the platform keys', () => {
    expect(embeddingConfigFromEnv({ AI_EMBEDDING_MODEL: 'openai:text-embedding-3-small', AI_EMBEDDING_DIMENSIONS: '512', OPENAI_API_KEY: 'sk-1' })).toEqual({
      provider: 'openai',
      model: 'text-embedding-3-small',
      dimensions: 512,
      platformKeys: { openai: 'sk-1' },
    })
    expect(embeddingConfigFromEnv({ AI_EMBEDDING_MODEL: 'fake' })).toMatchObject({ provider: null, model: 'fake-embedding' })
  })

  it('fails at startup on a provider without embeddings, a bad length, or an unknown model with no length', () => {
    expect(() => embeddingConfigFromEnv({ AI_EMBEDDING_MODEL: 'anthropic:claude-opus-5-5' })).toThrow(/no embeddings/)
    expect(() => embeddingConfigFromEnv({ AI_EMBEDDING_MODEL: 'text-embedding-3-small' })).toThrow(/provider:model/)
    expect(() => embeddingConfigFromEnv({ AI_EMBEDDING_MODEL: 'openai:text-embedding-3-small', AI_EMBEDDING_DIMENSIONS: '0' })).toThrow(/DIMENSIONS/)
    expect(() => embeddingConfigFromEnv({ AI_EMBEDDING_MODEL: 'openai:text-embedding-3-small', AI_EMBEDDING_DIMENSIONS: '12.5' })).toThrow(/DIMENSIONS/)
    expect(() => embeddingConfigFromEnv({ AI_EMBEDDING_MODEL: 'openai:text-embedding-9' })).toThrow(/vector length/)
  })
})

describe('createEmbedderSource', () => {
  const config = { provider: 'openai' as const, model: 'text-embedding-3-small', dimensions: 256, platformKeys: { openai: 'sk-platform' } }

  function recording() {
    const made: { model: string; apiKey: string; dimensions?: number }[] = []
    const factory: EmbedderFactory = (o) => {
      made.push(o)
      return new FakeEmbedder({ model: o.model, dimensions: o.dimensions })
    }
    return { made, embedders: { openai: factory } }
  }

  it("uses the caller's own key (BYOK) over the platform key", async () => {
    const ports = new MemoryAiPorts()
    ports.setProviderKey('u-own', 'openai', 'sk-own')
    const { made, embedders } = recording()
    const source = createEmbedderSource({ config, keys: ports.keys, embedders })
    await source.forCaller({ id: 'u-own' })
    await source.forCaller({ id: 'u-other' })
    expect(made).toEqual([
      { model: 'text-embedding-3-small', apiKey: 'sk-own', dimensions: 256 },
      { model: 'text-embedding-3-small', apiKey: 'sk-platform', dimensions: 256 },
    ])
  })

  it('is off for a caller with no key to use', async () => {
    const ports = new MemoryAiPorts()
    const source = createEmbedderSource({ config: { ...config, platformKeys: {} }, keys: ports.keys })
    expect(await source.forCaller({ id: 'u' })).toBeNull()
  })

  it('builds the OpenAI embedder by default, and one shared fake for `fake`', async () => {
    const ports = new MemoryAiPorts()
    expect(await createEmbedderSource({ config, keys: ports.keys }).forCaller({ id: 'u' })).toBeInstanceOf(OpenAiEmbedder)
    const fake = embedderSourceFromEnv({ AI_EMBEDDING_MODEL: 'fake' }, ports.keys)!
    const a = await fake.forCaller({ id: 'a' })
    expect(a).toBeInstanceOf(FakeEmbedder)
    expect(await fake.forCaller({ id: 'b' })).toBe(a)
    expect(embedderSourceFromEnv({}, ports.keys)).toBeNull()
  })
})
