import OpenAI from 'openai'
import type { Response, ResponseCreateParamsBase, ResponseUsage } from 'openai/resources/responses/responses'
import { failedCheck, KEY_CHECK_TIMEOUT_MS, MODEL_UNAVAILABLE, TIMED_OUT, type KeyChecker } from '../keyCheck'
import { ModelError, withUsage, type ModelAdapter, type ModelResult, type ModelUsage, type StreamEnd, type StructuredRequest } from '../model'
import type { Effort } from './anthropic'
import { DropNullMembers, strictJsonSchema } from './strictJson'

export interface OpenAiAdapterOptions {
  apiKey: string
  model: string
  /** Reasoning effort. Defaults to `medium`. */
  effort?: Effort
  /** Reasoning tokens count toward it. */
  maxTokens?: number
  timeoutMs?: number
  maxRetries?: number
  /** For tests: answer requests without the network. */
  fetch?: typeof fetch
}

/** GPT models through the OpenAI Responses API, with strict structured output checked again against our schema. */
export class OpenAiAdapter implements ModelAdapter {
  readonly provider = 'openai' as const
  readonly model: string
  private readonly client: OpenAI
  private readonly effort: Effort
  private readonly maxTokens: number

  constructor(options: OpenAiAdapterOptions) {
    this.model = options.model
    this.effort = options.effort ?? 'medium'
    this.maxTokens = options.maxTokens ?? 16_000
    this.client = new OpenAI({
      apiKey: options.apiKey,
      maxRetries: options.maxRetries ?? 2,
      timeout: options.timeoutMs ?? 120_000,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    })
  }

  private body(request: StructuredRequest<unknown>): ResponseCreateParamsBase {
    return {
      model: this.model,
      instructions: request.system,
      input: request.messages.map((m) => ({ role: m.role, content: m.content })),
      max_output_tokens: this.maxTokens,
      reasoning: { effort: this.effort },
      text: { format: { type: 'json_schema', name: formatName(request.task), schema: strictJsonSchema(request.schema), strict: true } },
      // Students' material stays out of OpenAI's stored responses.
      store: false,
    }
  }

  async generate<T>(request: StructuredRequest<T>): Promise<ModelResult<T>> {
    let response: Response
    try {
      response = await this.client.responses.create({ ...this.body(request), stream: false }, { signal: request.signal })
    } catch (err) {
      throw toModelError(err, request.signal)
    }
    const usage = usageOf(response.model, response.usage)
    if (refused(response)) throw new ModelError('provider_error', 'The model declined this request.', false, usage)
    if (response.status === 'incomplete') throw new ModelError('invalid_output', `The ${request.task} output was cut off before it finished.`, false, usage)
    let output: unknown
    try {
      output = JSON.parse(new DropNullMembers().push(response.output_text))
    } catch {
      throw new ModelError('invalid_output', `The ${request.task} output is not valid JSON.`, false, usage)
    }
    const parsed = request.schema.safeParse(output)
    if (!parsed.success) throw new ModelError('invalid_output', `The ${request.task} output does not match the schema.`, false, usage)
    return { output: parsed.data, usage }
  }

  async *streamJson(request: StructuredRequest<unknown>): AsyncGenerator<string, StreamEnd, void> {
    const nulls = new DropNullMembers()
    let chars = 0
    let refusal = false
    let final: Response | undefined
    try {
      const stream = await this.client.responses.create({ ...this.body(request), stream: true }, { signal: request.signal })
      for await (const event of stream) {
        if (event.type === 'response.output_text.delta') {
          chars += event.delta.length
          const text = nulls.push(event.delta)
          if (text) yield text
        } else if (event.type === 'response.refusal.delta') refusal = true
        else if (event.type === 'response.completed' || event.type === 'response.incomplete') final = event.response
        else if (event.type === 'response.failed') {
          throw new ModelError('provider_error', 'The AI provider could not finish the answer. Try again shortly.', true, usageOf(event.response.model, event.response.usage))
        } else if (event.type === 'error') throw new ModelError('provider_error', 'The AI provider could not finish the answer. Try again shortly.')
      }
    } catch (err) {
      throw withUsage(toModelError(err, request.signal), estimatedUsage(this.model, request, chars))
    }
    if (!final) throw withUsage(new ModelError('provider_error', 'The AI provider ended the answer early.'), estimatedUsage(this.model, request, chars))
    const usage = usageOf(final.model, final.usage)
    if (refusal || refused(final)) throw new ModelError('provider_error', 'The model declined this request.', false, usage)
    return { usage, complete: final.status !== 'incomplete' }
  }
}

/** The format name the API takes: letters, digits, `_` and `-`, at most 64. */
const formatName = (task: string) => task.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'output'

function refused(response: Response): boolean {
  if (response.incomplete_details?.reason === 'content_filter') return true
  return response.output.some((item) => item.type === 'message' && item.content.some((c) => c.type === 'refusal'))
}

/**
 * What a stream that broke had used. OpenAI reports usage only at the end, so both sides are estimated at about
 * 4 characters a token; reasoning before the text is not counted.
 */
function estimatedUsage(model: string, request: StructuredRequest<unknown>, chars: number): ModelUsage {
  const sent = request.system.length + request.messages.reduce((sum, m) => sum + m.content.length, 0)
  return usageOf(model, { input_tokens: Math.ceil(sent / 4), output_tokens: Math.ceil(chars / 4) })
}

/** Provider errors as C-3 codes. Messages are ours, so nothing from the request (a key included) leaks out. */
export function toModelError(err: unknown, signal?: AbortSignal): unknown {
  // The pipeline turns an abort into a `cancelled` event itself.
  if (signal?.aborted || err instanceof OpenAI.APIUserAbortError) return err
  if (err instanceof ModelError) return err
  if (err instanceof OpenAI.AuthenticationError || err instanceof OpenAI.PermissionDeniedError) {
    return new ModelError('provider_auth', 'The AI provider rejected the API key.')
  }
  if (err instanceof OpenAI.RateLimitError) return new ModelError('provider_error', 'The AI provider is rate limiting requests. Try again shortly.')
  if (err instanceof OpenAI.InternalServerError) return new ModelError('provider_error', 'The AI provider is unavailable or overloaded. Try again shortly.')
  if (err instanceof OpenAI.APIConnectionError) return new ModelError('provider_error', 'Could not reach the AI provider.')
  // An error event part way through a stream has no HTTP status: the provider failed, not our request.
  if (err instanceof OpenAI.APIError && err.status === undefined) return new ModelError('provider_error', 'The AI provider could not finish the answer. Try again shortly.')
  // Our request was wrong (bad model id, too large): retrying the same request won't help.
  if (err instanceof OpenAI.APIError) return new ModelError('provider_error', `The AI provider refused the request (${err.status ?? 'no status'}).`, false)
  return err
}

/**
 * Checks a BYOK key (C2.1) with one models call, which costs no tokens: the model's own entry when one is
 * given, else the list.
 */
export const checkOpenAiKey: KeyChecker = async (apiKey, options = {}) => {
  const { model, signal } = options
  const client = new OpenAI({
    apiKey,
    maxRetries: 0,
    timeout: options.timeoutMs ?? KEY_CHECK_TIMEOUT_MS,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
  try {
    if (model === undefined) await client.models.list({ signal })
    else await client.models.retrieve(model, { signal })
    return { ok: true }
  } catch (err) {
    if (model !== undefined && err instanceof OpenAI.NotFoundError) return MODEL_UNAVAILABLE
    if (err instanceof OpenAI.APIConnectionTimeoutError) return TIMED_OUT
    return failedCheck(toModelError(err, signal))
  }
}

interface Price {
  input: number
  cachedInput: number
  output: number
}

// US$ per million tokens, from OpenAI's price list (standard tier). Unknown models report no cost rather than a wrong one.
const PRICES: Record<string, Price> = {
  'gpt-6.2-astra': { input: 8, cachedInput: 0.4, output: 40 },
  'gpt-6.2-sol': { input: 2, cachedInput: 0.1, output: 10 },
  'gpt-6.1-terra': { input: 1, cachedInput: 0.05, output: 5 },
  'gpt-6-luna': { input: 0.1, cachedInput: 0.01, output: 0.5 },
}
// Past this many input tokens the whole request costs more: input and cached input double, output is 1.5 times.
const LONG_CONTEXT = 272_000

/** A dated snapshot ("gpt-6.2-sol-2026-10-01") costs what its model does. */
function priceOf(model: string): Price | undefined {
  return PRICES[model] ?? PRICES[model.replace(/-\d{4}-\d{2}-\d{2}$/, '')]
}

type UsageLike = Pick<ResponseUsage, 'input_tokens' | 'output_tokens'> & {
  input_tokens_details?: Partial<ResponseUsage.InputTokensDetails> | null
}

/** Cached and cache-written tokens are counted inside `input_tokens`; reasoning tokens inside `output_tokens`. */
export function usageOf(model: string, usage: UsageLike | undefined | null): ModelUsage {
  if (!usage) return { model, tokensIn: 0, tokensOut: 0 }
  const tokensIn = usage.input_tokens
  const cached = usage.input_tokens_details?.cached_tokens ?? 0
  const written = usage.input_tokens_details?.cache_write_tokens ?? 0
  const base = priceOf(model)
  const price = base && tokensIn > LONG_CONTEXT ? { input: base.input * 2, cachedInput: base.cachedInput * 2, output: base.output * 1.5 } : base
  // Cache writes at 1.25 times the input rate, as listed for GPT-6.2 Astra.
  const costUsd = price
    ? (Math.max(0, tokensIn - cached - written) * price.input + cached * price.cachedInput + written * price.input * 1.25 + usage.output_tokens * price.output) / 1_000_000
    : undefined
  return { model, tokensIn, tokensOut: usage.output_tokens, ...(costUsd !== undefined ? { costUsd } : {}) }
}
