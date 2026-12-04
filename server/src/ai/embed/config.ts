import { parseModelRef, PROVIDERS } from '../gateway'
import type { AiCaller, KeysPort, Provider } from '../ports'
import type { Embedder } from './embedder'
import { FakeEmbedder } from './fake'
import { OPENAI_EMBEDDING_DIMENSIONS, OpenAiEmbedder } from './openai'

/**
 * Which embedding model to use (C2.2), apart from the chat models' config in gateway.ts:
 *   AI_EMBEDDING_MODEL       provider:model, e.g. openai:text-embedding-3-small. Unset: embeddings are off and
 *                            search and related nodes use keywords only. `fake`: the built-in embedder, no key.
 *   AI_EMBEDDING_DIMENSIONS  optional shorter vectors (text-embedding-3 models). Default: the model's own length.
 * Keys are the gateway's: <PROVIDER>_API_KEY, or the caller's own key (BYOK) through the keys port.
 */

export interface EmbeddingConfig {
  /** null for the fake. */
  provider: Provider | null
  model: string
  dimensions?: number
  /** Platform keys. A caller's own key (BYOK) wins over these. */
  platformKeys: Partial<Record<Provider, string>>
}

export type EmbedderFactory = (options: { model: string; apiKey: string; dimensions?: number }) => Embedder

/** Providers with an embeddings API we support. Anthropic has none. */
export const DEFAULT_EMBEDDERS: Partial<Record<Provider, EmbedderFactory>> = {
  openai: (o) => new OpenAiEmbedder(o),
}

/** Throws on a malformed value, so a typo fails at startup instead of on the first request. Null when embeddings are off. */
export function embeddingConfigFromEnv(env: Record<string, string | undefined>, embedders = DEFAULT_EMBEDDERS): EmbeddingConfig | null {
  const value = env.AI_EMBEDDING_MODEL?.trim()
  if (!value) return null
  const dims = env.AI_EMBEDDING_DIMENSIONS?.trim()
  const dimensions = dims ? Number(dims) : undefined
  if (dimensions !== undefined && !(Number.isInteger(dimensions) && dimensions > 0 && dimensions <= 4096)) {
    throw new Error('AI_EMBEDDING_DIMENSIONS must be a whole number from 1 to 4096')
  }
  const platformKeys: EmbeddingConfig['platformKeys'] = {}
  for (const provider of PROVIDERS) {
    const key = env[`${provider.toUpperCase()}_API_KEY`]
    if (key) platformKeys[provider] = key
  }
  if (value === 'fake' || value.startsWith('fake:')) return { provider: null, model: value.slice(5) || 'fake-embedding', dimensions, platformKeys }

  const ref = parseModelRef(value)
  if (!embedders[ref.provider]) {
    const supported = Object.keys(embedders).join(', ')
    throw new Error(`AI_EMBEDDING_MODEL: ${ref.provider} has no embeddings here; use ${supported} (e.g. openai:text-embedding-3-small) or fake`)
  }
  if (ref.provider === 'openai' && !dimensions && !OPENAI_EMBEDDING_DIMENSIONS[ref.model]) {
    throw new Error(`AI_EMBEDDING_DIMENSIONS: set the vector length for ${ref.model}`)
  }
  return { provider: ref.provider, model: ref.model, dimensions, platformKeys }
}

export interface EmbedderSource {
  /** The embedder for this caller, or null when they have no key to use: then everything falls back to keywords. */
  forCaller(caller: AiCaller): Promise<Embedder | null>
}

export function createEmbedderSource(deps: { config: EmbeddingConfig; keys: KeysPort; embedders?: Partial<Record<Provider, EmbedderFactory>> }): EmbedderSource {
  const { config, keys } = deps
  const { provider, model, dimensions } = config
  if (!provider) {
    // One instance, so its vectors are the same for everyone.
    const fake = new FakeEmbedder({ model, ...(dimensions ? { dimensions } : {}) })
    return { forCaller: async () => fake }
  }
  const factory = (deps.embedders ?? DEFAULT_EMBEDDERS)[provider]
  if (!factory) throw new Error(`${provider} has no embeddings here`)
  return {
    async forCaller(caller) {
      const apiKey = (await keys.providerKey(caller, provider)) ?? config.platformKeys[provider]
      return apiKey ? factory({ model, apiKey, dimensions }) : null
    },
  }
}

/** The source the AI routes use by default: from the environment, or null when AI_EMBEDDING_MODEL is unset. */
export function embedderSourceFromEnv(env: Record<string, string | undefined>, keys: KeysPort): EmbedderSource | null {
  const config = embeddingConfigFromEnv(env)
  return config ? createEmbedderSource({ config, keys }) : null
}
