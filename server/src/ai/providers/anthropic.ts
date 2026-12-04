import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import { failedCheck, KEY_CHECK_TIMEOUT_MS, MODEL_UNAVAILABLE, TIMED_OUT, type KeyChecker } from '../keyCheck'
import { ModelError, withUsage, type ModelAdapter, type ModelMessage, type ModelResult, type ModelUsage, type StreamEnd, type StructuredRequest } from '../model'
import { checkImages } from '../vision/image'

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface AnthropicAdapterOptions {
  apiKey: string
  model: string
  /** Defaults to `medium`, set explicitly because the default differs between models. */
  effort?: Effort
  maxTokens?: number
  timeoutMs?: number
  maxRetries?: number
  /** For tests: answer requests without the network. */
  fetch?: typeof fetch
}

// Models that accept the server-side refusal fallback; other models reject the field.
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5'])
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

/** Claude through the Anthropic API, with structured output checked twice: by the SDK, then by our schema. */
export class AnthropicAdapter implements ModelAdapter {
  readonly provider = 'anthropic' as const
  readonly model: string
  /** Every Claude model we route to reads images (the vision guide lists them all). */
  readonly vision = true
  private readonly client: Anthropic
  private readonly effort: Effort
  private readonly maxTokens: number

  constructor(options: AnthropicAdapterOptions) {
    this.model = options.model
    this.effort = options.effort ?? 'medium'
    this.maxTokens = options.maxTokens ?? 16_000
    this.client = new Anthropic({
      apiKey: options.apiKey,
      maxRetries: options.maxRetries ?? 2,
      timeout: options.timeoutMs ?? 120_000,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    })
  }

  async generate<T>(request: StructuredRequest<T>): Promise<ModelResult<T>> {
    const fallback = FALLBACK_MODELS.has(this.model)
    const messages = toParams(request.messages)
    let response
    try {
      response = await this.client.beta.messages.parse(
        {
          model: this.model,
          max_tokens: this.maxTokens,
          system: request.system,
          messages,
          output_config: { effort: this.effort, format: betaZodOutputFormat(request.schema) },
          ...(fallback ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
        },
        { signal: request.signal },
      )
    } catch (err) {
      throw toModelError(err, request.signal)
    }

    if (response.stop_reason === 'refusal') throw new ModelError('provider_error', 'The model declined this request.', false)
    if (response.stop_reason === 'max_tokens') throw new ModelError('invalid_output', `The ${request.task} output was cut off before it finished.`)
    const parsed = request.schema.safeParse(response.parsed_output)
    if (!parsed.success) throw new ModelError('invalid_output', `The ${request.task} output does not match the schema.`)
    return { output: parsed.data, usage: usageOf(response.model, response.usage) }
  }

  async *streamJson(request: StructuredRequest<unknown>): AsyncGenerator<string, StreamEnd, void> {
    const fallback = FALLBACK_MODELS.has(this.model)
    const messages = toParams(request.messages)
    // The schema without the SDK's parser, which would fail the whole answer for one bad field at the end.
    const { schema } = betaZodOutputFormat(request.schema)
    let final
    let stream: ReturnType<typeof this.client.beta.messages.stream> | undefined
    let chars = 0
    try {
      stream = this.client.beta.messages.stream(
        {
          model: this.model,
          max_tokens: this.maxTokens,
          system: request.system,
          messages,
          output_config: { effort: this.effort, format: { type: 'json_schema', schema } },
          ...(fallback ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
        },
        { signal: request.signal },
      )
      for await (const event of stream) {
        if (event.type !== 'content_block_delta' || event.delta.type !== 'text_delta') continue
        chars += event.delta.text.length
        yield event.delta.text
      }
      final = await stream.finalMessage()
    } catch (err) {
      throw withUsage(toModelError(err, request.signal), partialUsage(stream?.currentMessage, chars))
    }
    if (final.stop_reason === 'refusal') throw new ModelError('provider_error', 'The model declined this request.', false)
    return { usage: usageOf(final.model, final.usage), complete: final.stop_reason !== 'max_tokens' }
  }
}

/**
 * Our turns as the API's. Images go before the turn's text, as base64 image blocks, after a check against the
 * provider's limits: a refused image fails here, before the upload, with nothing spent.
 */
function toParams(messages: ModelMessage[]): Anthropic.Beta.Messages.BetaMessageParam[] {
  checkImages(messages)
  return messages.map(({ role, content, images }) => {
    if (!images?.length) return { role, content }
    const blocks: Anthropic.Beta.Messages.BetaContentBlockParam[] = images.map((image) => ({
      type: 'image',
      source: { type: 'base64', media_type: image.mediaType, data: image.data },
    }))
    // The API refuses an empty text block, and an image alone is a valid turn.
    if (content) blocks.push({ type: 'text', text: content })
    return { role, content: blocks }
  })
}

/**
 * What a stream that broke had used. Input tokens come with the first event; output tokens only with the last,
 * so they are estimated from the text received, about 4 characters a token.
 */
function partialUsage(message: { model: string; usage: UsageLike } | undefined, chars: number): ModelUsage | undefined {
  if (!message) return undefined
  return usageOf(message.model, { ...message.usage, output_tokens: Math.max(message.usage.output_tokens, Math.ceil(chars / 4)) })
}

/** Provider errors as C-3 codes. Messages are ours, so nothing from the request (a key included) leaks out. */
export function toModelError(err: unknown, signal?: AbortSignal): unknown {
  // The pipeline turns an abort into a `cancelled` event itself.
  if (signal?.aborted || err instanceof Anthropic.APIUserAbortError) return err
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new ModelError('provider_auth', 'The AI provider rejected the API key.')
  }
  if (err instanceof Anthropic.RateLimitError) return new ModelError('provider_error', 'The AI provider is rate limiting requests. Try again shortly.')
  if (err instanceof Anthropic.InternalServerError) return new ModelError('provider_error', 'The AI provider is unavailable or overloaded. Try again shortly.')
  if (err instanceof Anthropic.APIConnectionError) return new ModelError('provider_error', 'Could not reach the AI provider.')
  // Our request was wrong (bad model id, too large): retrying the same request won't help.
  if (err instanceof Anthropic.APIError) return new ModelError('provider_error', `The AI provider refused the request (${err.status ?? 'no status'}).`, false)
  // Raised by the SDK when the output fails the schema it was given.
  if (err instanceof Anthropic.AnthropicError) return new ModelError('invalid_output', 'The model output does not match the schema.')
  return err
}

/**
 * Checks a BYOK key (C2.1) with one models call, which costs no tokens: the model's own entry when one is
 * given, else the first entry of the list.
 */
export const checkAnthropicKey: KeyChecker = async (apiKey, options = {}) => {
  const { model, signal } = options
  const client = new Anthropic({
    apiKey,
    maxRetries: 0,
    timeout: options.timeoutMs ?? KEY_CHECK_TIMEOUT_MS,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
  try {
    if (model === undefined) await client.models.list({ limit: 1 }, { signal })
    // A retired model keeps its entry, but requests naming it fail.
    else if ((await client.models.retrieve(model, {}, { signal })).lifecycle === 'retired') return MODEL_UNAVAILABLE
    return { ok: true }
  } catch (err) {
    if (model !== undefined && err instanceof Anthropic.NotFoundError) return MODEL_UNAVAILABLE
    if (err instanceof Anthropic.APIConnectionTimeoutError) return TIMED_OUT
    return failedCheck(toModelError(err, signal))
  }
}

interface Price {
  input: number
  output: number
  cacheRead: number
}

// US$ per million tokens, from the Anthropic price list. Unknown models report no cost rather than a wrong one.
const PRICES: Record<string, Price> = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
}
// Haiku 5.5 costs more once a prompt passes 100K tokens.
const HAIKU_LONG: Price = { input: 0.5, output: 2.5, cacheRead: 0.05 }

interface UsageLike {
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
}

/** `model` is the one that answered, which differs from the requested one after a fallback. */
export function usageOf(model: string, usage: UsageLike): ModelUsage {
  const cacheWrite = usage.cache_creation_input_tokens ?? 0
  const cacheRead = usage.cache_read_input_tokens ?? 0
  const tokensIn = usage.input_tokens + cacheWrite + cacheRead
  const base = PRICES[model]
  const price = model === 'claude-haiku-5-5' && tokensIn > 100_000 ? HAIKU_LONG : base
  const costUsd = price
    ? (usage.input_tokens * price.input + cacheWrite * price.input * 1.25 + cacheRead * price.cacheRead + usage.output_tokens * price.output) / 1_000_000
    : undefined
  return { model, tokensIn, tokensOut: usage.output_tokens, ...(costUsd !== undefined ? { costUsd } : {}) }
}
