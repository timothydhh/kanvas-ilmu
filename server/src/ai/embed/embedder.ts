import type { ModelUsage } from '../model'
import type { Provider } from '../ports'

/**
 * Embeddings (C2.2, PRD D7 and §8.2 "embedding model"): text in, a vector out, so nodes can be compared by
 * meaning. Search and "related nodes" use them now; concept matching (LX7) can later rank a proposed
 * concept against the board with the same pieces. Embedding models answer through a different API than
 * the chat models, so they have their own interface and config (embed/config.ts), not ModelAdapter.
 */

/** float32 is what providers send, and it halves the memory the cache needs. */
export type Vector = Float32Array

export interface EmbedResult {
  /** One per input text, in input order, each `dimensions` long. */
  vectors: Vector[]
  /** `tokensOut` is always 0: an embedding call bills input only. */
  usage: ModelUsage
}

export interface Embedder {
  /** null for embedders that call no provider, like the fake. */
  readonly provider: Provider | null
  readonly model: string
  /** Length of every vector. Part of the cache key: the same model shortened to other lengths gives other vectors. */
  readonly dimensions: number
  /**
   * Throws ModelError for provider failures, like a ModelAdapter, and lets an abort through unchanged.
   * A blank text gets a zero vector without a provider call (providers reject empty input).
   */
  embed(texts: readonly string[], signal?: AbortSignal): Promise<EmbedResult>
}

/** Two calls' usage as one. The model is the later call's. */
export function addUsage(a: ModelUsage | null, b: ModelUsage): ModelUsage {
  if (!a) return b
  const cost = a.costUsd !== undefined && b.costUsd !== undefined ? a.costUsd + b.costUsd : undefined
  return { model: b.model, tokensIn: a.tokensIn + b.tokensIn, tokensOut: a.tokensOut + b.tokensOut, ...(cost !== undefined ? { costUsd: cost } : {}) }
}
