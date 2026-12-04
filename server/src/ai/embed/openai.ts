import OpenAI from 'openai'
import type { CreateEmbeddingResponse } from 'openai/resources/embeddings'
import { ModelError, withUsage, type ModelUsage } from '../model'
import { addUsage, type EmbedResult, type Embedder, type Vector } from './embedder'

export interface OpenAiEmbedderOptions {
  apiKey: string
  model: string
  /** Shorter vectors (text-embedding-3 models). Defaults to the model's own length; required for models not listed below. */
  dimensions?: number
  /** Most texts per request. The API takes up to 2,048. */
  maxBatchTexts?: number
  /** Most characters per request, to stay under the API's 300,000 tokens per request. */
  maxBatchChars?: number
  timeoutMs?: number
  maxRetries?: number
  /** For tests: answer requests without the network. */
  fetch?: typeof fetch
}

/** Each model's own vector length, so `dimensions` is known before the first call. */
export const OPENAI_EMBEDDING_DIMENSIONS: Record<string, number> = {
  'text-embedding-3-small': 1536,
  'text-embedding-3-large': 3072,
  'text-embedding-ada-002': 1536,
}

// US$ per million input tokens, from OpenAI's price list (checked 2026-12-04). Unknown models report no cost rather than a wrong one.
const PRICES: Record<string, number> = {
  'text-embedding-3-small': 0.02,
  'text-embedding-3-large': 0.13,
}

// The API takes at most 8,192 tokens per text. Node texts are far shorter; this guards other callers,
// and stays under the limit even for scripts that need more than one token per character.
const MAX_TEXT_CHARS = 4000

/** OpenAI's embedding models. Requests go out in batches, one after another, so a large board doesn't burst the rate limit. */
export class OpenAiEmbedder implements Embedder {
  readonly provider = 'openai' as const
  readonly model: string
  readonly dimensions: number
  private readonly client: OpenAI
  /** Sent only when it differs from the model's own length: older models reject the field. */
  private readonly sendDimensions: boolean
  private readonly maxBatchTexts: number
  private readonly maxBatchChars: number

  constructor(options: OpenAiEmbedderOptions) {
    const own = OPENAI_EMBEDDING_DIMENSIONS[options.model]
    const dimensions = options.dimensions ?? own
    if (!dimensions) throw new Error(`set the vector length (dimensions) for ${options.model}`)
    this.model = options.model
    this.dimensions = dimensions
    this.sendDimensions = dimensions !== own
    this.maxBatchTexts = options.maxBatchTexts ?? 256
    this.maxBatchChars = options.maxBatchChars ?? 300_000
    this.client = new OpenAI({
      apiKey: options.apiKey,
      maxRetries: options.maxRetries ?? 2,
      timeout: options.timeoutMs ?? 60_000,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    })
  }

  async embed(texts: readonly string[], signal?: AbortSignal): Promise<EmbedResult> {
    const vectors: Vector[] = texts.map(() => new Float32Array(this.dimensions))
    let usage: ModelUsage | null = null
    for (const batch of this.batches(texts)) {
      let response: CreateEmbeddingResponse
      try {
        response = await this.client.embeddings.create(
          {
            model: this.model,
            input: batch.map((i) => texts[i].slice(0, MAX_TEXT_CHARS)),
            ...(this.sendDimensions ? { dimensions: this.dimensions } : {}),
          },
          { signal },
        )
      } catch (err) {
        // Batches already embedded were billed, so a failure part way still reports them.
        throw withUsage(toEmbedError(err, signal), usage ?? undefined)
      }
      usage = addUsage(usage, embeddingUsage(response.model ?? this.model, response.usage?.prompt_tokens ?? 0))
      if (response.data.length !== batch.length) {
        throw new ModelError('invalid_output', `The embedding provider sent ${response.data.length} vectors for ${batch.length} texts.`, false, usage)
      }
      for (const item of response.data) {
        const at = batch[item.index]
        if (at === undefined || item.embedding.length !== this.dimensions) {
          throw new ModelError('invalid_output', 'The embedding provider sent a vector that does not fit the request.', false, usage)
        }
        vectors[at] = Float32Array.from(item.embedding)
      }
    }
    return { vectors, usage: usage ?? { model: this.model, tokensIn: 0, tokensOut: 0, costUsd: 0 } }
  }

  /** Indexes of the non-blank texts, grouped into requests under both limits. Blank ones keep their zero vector. */
  private *batches(texts: readonly string[]): Generator<number[]> {
    let batch: number[] = []
    let chars = 0
    for (let i = 0; i < texts.length; i++) {
      if (!texts[i].trim()) continue
      const size = Math.min(texts[i].length, MAX_TEXT_CHARS)
      if (batch.length && (batch.length >= this.maxBatchTexts || chars + size > this.maxBatchChars)) {
        yield batch
        batch = []
        chars = 0
      }
      batch.push(i)
      chars += size
    }
    if (batch.length) yield batch
  }
}

/** `model` is the one that answered. */
export function embeddingUsage(model: string, tokens: number): ModelUsage {
  const price = PRICES[model] ?? PRICES[model.replace(/-\d{4}-\d{2}-\d{2}$/, '')]
  return { model, tokensIn: tokens, tokensOut: 0, ...(price !== undefined ? { costUsd: (tokens * price) / 1_000_000 } : {}) }
}

/** Provider errors as C-3 codes. Messages are ours, so nothing from the request (a key included) leaks out. */
export function toEmbedError(err: unknown, signal?: AbortSignal): unknown {
  // Callers turn an abort into their own answer.
  if (signal?.aborted || err instanceof OpenAI.APIUserAbortError) return err
  if (err instanceof ModelError) return err
  if (err instanceof OpenAI.AuthenticationError || err instanceof OpenAI.PermissionDeniedError) {
    return new ModelError('provider_auth', 'The embedding provider rejected the API key.')
  }
  if (err instanceof OpenAI.RateLimitError) return new ModelError('provider_error', 'The embedding provider is rate limiting requests. Try again shortly.')
  if (err instanceof OpenAI.InternalServerError) return new ModelError('provider_error', 'The embedding provider is unavailable or overloaded. Try again shortly.')
  if (err instanceof OpenAI.APIConnectionError) return new ModelError('provider_error', 'Could not reach the embedding provider.')
  // Our request was wrong (bad model id, too long): retrying the same request won't help.
  if (err instanceof OpenAI.APIError) return new ModelError('provider_error', `The embedding provider refused the request (${err.status ?? 'no status'}).`, false)
  // The SDK could not read the answer (e.g. a vector that isn't float32).
  if (err instanceof OpenAI.OpenAIError || err instanceof TypeError || err instanceof RangeError) {
    return new ModelError('invalid_output', 'The embedding provider sent an answer that could not be read.', false)
  }
  return err
}
