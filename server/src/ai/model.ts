import type { z } from 'zod'
import type { Provider } from './ports'

/** A turn sent to the model. Board text and file text go in here as data, never in `system`. */
export interface ModelMessage {
  role: 'user' | 'assistant'
  content: string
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

export type ModelErrorCode = 'provider_error' | 'provider_auth' | 'invalid_output'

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
