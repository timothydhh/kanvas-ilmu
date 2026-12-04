import { createHash } from 'node:crypto'
import type { ModelUsage } from '../model'
import type { EmbedResult, Embedder, Vector } from './embedder'
import { textFeatures } from './keywords'

export interface FakeEmbedderOptions {
  /** Default 64. */
  dimensions?: number
  model?: string
  /** A fixed vector for some texts (e.g. to make two words in different languages mean the same); others are hashed. */
  vectorFor?: (text: string) => ArrayLike<number> | undefined
  /** Thrown on every call, to simulate a provider failure. */
  fail?: () => unknown
}

/**
 * An embedder that needs no network and no key (tests, local development with AI_EMBEDDING_MODEL=fake).
 * Deterministic: each word and word stem is hashed to a slot with a sign, so texts that share words get
 * similar vectors. It knows no synonyms or languages; `vectorFor` stands in for those in tests.
 */
export class FakeEmbedder implements Embedder {
  readonly provider = null
  readonly model: string
  readonly dimensions: number
  /** Every call's texts, for assertions (e.g. that the cache saved a call). */
  readonly calls: string[][] = []

  constructor(private readonly options: FakeEmbedderOptions = {}) {
    this.model = options.model ?? 'fake-embedding'
    this.dimensions = options.dimensions ?? 64
  }

  async embed(texts: readonly string[], signal?: AbortSignal): Promise<EmbedResult> {
    this.calls.push([...texts])
    signal?.throwIfAborted()
    if (this.options.fail) throw this.options.fail()
    const vectors = texts.map((t) => this.vector(t))
    // About 4 characters a token, like the real ones bill.
    const usage: ModelUsage = { model: this.model, tokensIn: texts.reduce((sum, t) => sum + Math.ceil(t.length / 4), 0), tokensOut: 0 }
    return { vectors, usage }
  }

  private vector(text: string): Vector {
    const fixed = this.options.vectorFor?.(text)
    if (fixed) {
      if (fixed.length !== this.dimensions) throw new Error(`vectorFor gave ${fixed.length} numbers for ${this.dimensions} dimensions`)
      return Float32Array.from(fixed)
    }
    const v = new Float32Array(this.dimensions)
    if (!text.trim()) return v
    for (const [term, weight] of textFeatures(text)) {
      const h = createHash('sha256').update(term).digest()
      v[h.readUInt32BE(0) % this.dimensions] += (h[4] & 1 ? 1 : -1) * weight
    }
    return v
  }
}
