import type { z } from 'zod'
import type { Provider } from './ports'

/** A turn sent to the model. Board text and file text go in here as data, never in `system`. */
export interface ModelMessage {
  role: 'user' | 'assistant'
  content: string
  /**
   * Pictures sent with this turn, ahead of its text (C2.4). User turns only, and only to an adapter with `vision`:
   * one without it may drop them silently, so check `vision` first. `vision/image.ts` builds these and holds the limits.
   */
  images?: ModelImage[]
}

/** The formats every vision model we use accepts. Anything else is converted by the student or refused. */
export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

export interface ModelImage {
  mediaType: ImageMediaType
  /** The image's bytes in base64, on one line. */
  data: string
}

export interface StructuredRequest<T> {
  /** Names the step (e.g. 'outline', 'expand'), for logs, `ai_jobs` and the fake's script. */
  task: string
  system: string
  messages: ModelMessage[]
  /** The adapter must return output that passes this schema, or throw ModelError('invalid_output'). */
  schema: z.ZodType<T>
  signal?: AbortSignal
}

export interface ModelUsage {
  model: string
  tokensIn: number
  tokensOut: number
  costUsd?: number
}

export interface ModelResult<T> {
  output: T
  usage: ModelUsage
}

/** How a streamed call ended. `complete` is false when the output was cut off at the token limit. */
export interface StreamEnd {
  usage: ModelUsage
  complete: boolean
}

/** One per provider (C1.1 adds the first real one). Keys stay inside the adapter. */
export interface ModelAdapter {
  /** null for adapters that call no provider, like the fake. */
  readonly provider: Provider | null
  readonly model: string
  /** Whether the model reads `images`. Absent means it doesn't, so image input is refused before any call. */
  readonly vision?: boolean
  /** A cheaper model on the same key for the fact-check (U14). Absent: the job skips the fact-check. */
  readonly checker?: ModelAdapter
  generate<T>(request: StructuredRequest<T>): Promise<ModelResult<T>>
  /**
   * The output's JSON text as the model writes it (C1.5). The schema shapes the output but the adapter does not
   * check it: the caller checks each piece as it arrives. `jsonText` stands in for adapters without it.
   */
  streamJson?(request: StructuredRequest<unknown>): AsyncGenerator<string, StreamEnd, void>
}

/** Streams through the adapter when it can, else sends the whole checked output as one piece. */
export async function* jsonText(model: ModelAdapter, request: StructuredRequest<unknown>): AsyncGenerator<string, StreamEnd, void> {
  if (model.streamJson) return yield* model.streamJson(request)
  const { output, usage } = await model.generate(request)
  yield JSON.stringify(output)
  return { usage, complete: true }
}

/** `input_unreadable`: an input the model can't take, such as an image over the provider's limits. Refused before the call. */
export type ModelErrorCode = 'provider_error' | 'provider_auth' | 'invalid_output' | 'input_unreadable'

/** What adapters throw for provider failures. Maps one to one onto C-3 `error` events. */
export class ModelError extends Error {
  constructor(
    public readonly code: ModelErrorCode,
    message: string,
    public readonly retryable = code === 'provider_error',
    /** What the call cost when the provider did answer (e.g. output that missed the schema), so a retry still reports it. */
    public readonly usage?: ModelUsage,
  ) {
    super(message)
    this.name = 'ModelError'
  }
}

// Usage of a call that failed with an error we must not wrap, such as an abort.
const spentBeforeFailing = new WeakMap<object, ModelUsage>()

/**
 * Attaches what a call had used before it failed, so a run that breaks part way is still charged for it.
 * A ModelError carries it in `usage`; any other error (an abort) keeps its identity.
 */
export function withUsage(err: unknown, usage: ModelUsage | undefined): unknown {
  if (!usage) return err
  if (err instanceof ModelError) return err.usage ? err : new ModelError(err.code, err.message, err.retryable, usage)
  if (typeof err === 'object' && err !== null) spentBeforeFailing.set(err, usage)
  return err
}

/** What a failed call had used, when its adapter knew. */
export function usageOfError(err: unknown): ModelUsage | undefined {
  if (err instanceof ModelError) return err.usage
  return typeof err === 'object' && err !== null ? spentBeforeFailing.get(err) : undefined
}
