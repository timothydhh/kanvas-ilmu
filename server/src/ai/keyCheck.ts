import { z } from 'zod'
import { MAX_API_KEY_LENGTH, type AiKeyTestRequest, type AiKeyTestResult } from '../../../src/shared/ai'
import { ModelError } from './model'
import type { Provider } from './ports'

/**
 * BYOK key checks (C2.1) behind POST /ai/keys/test. Each provider module exports a checker next to its adapter,
 * and gateway.ts lists them beside the adapters. A check makes one models call, which costs no tokens, and never
 * puts the key in a result, an error or the log.
 */

export interface KeyCheckOptions {
  /** Also check that the key can use this model. */
  model?: string
  signal?: AbortSignal
  timeoutMs?: number
  /** For tests: answer requests without the network. */
  fetch?: typeof fetch
}

/** Resolves with the answer for any provider failure. Rejects only on an abort or a bug. */
export type KeyChecker = (apiKey: string, options?: KeyCheckOptions) => Promise<AiKeyTestResult>

/** Short, since the user is waiting on a button. Checkers don't retry either: trying again is one click. */
export const KEY_CHECK_TIMEOUT_MS = 10_000

// Printable ASCII with no spaces: every provider's keys fit, and a stray newline can't reach an HTTP header.
const token = (max: number) => z.string().trim().min(1).max(max).regex(/^[\x21-\x7e]+$/, 'must be printable characters with no spaces')

/** C-3 `AiKeyTestRequest`. Issue messages name the field and the rule, never the value. */
export const AiKeyTestRequestSchema = z.strictObject({
  provider: z.enum(['anthropic', 'openai', 'gemini', 'openrouter', 'ollama']),
  apiKey: token(MAX_API_KEY_LENGTH),
  model: token(100).optional(),
})

// Fails to compile when C-3 and the schema drift apart.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Assert<T extends true> = T
export type KeyTestMatchesC3 = Assert<Same<z.infer<typeof AiKeyTestRequestSchema>, AiKeyTestRequest>>

const NAMES: Record<Provider, string> = { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Gemini', openrouter: 'OpenRouter', ollama: 'Ollama' }

export function unsupportedProvider(provider: Provider): AiKeyTestResult {
  return { ok: false, code: 'unsupported', message: `Testing ${NAMES[provider]} keys is not supported yet.`, retryable: false }
}

export const MODEL_UNAVAILABLE: AiKeyTestResult = { ok: false, code: 'model_unavailable', message: 'The key works, but this model is not available to it.', retryable: false }

export const TIMED_OUT: AiKeyTestResult = { ok: false, code: 'provider_error', message: 'The AI provider did not answer in time. Try again shortly.', retryable: true }

/** The answer for an error the adapter's `toModelError` mapped. Anything else (an abort, a bug) is rethrown. */
export function failedCheck(err: unknown): AiKeyTestResult {
  if (!(err instanceof ModelError)) throw err
  if (err.code === 'provider_auth' || err.code === 'provider_error') return { ok: false, code: err.code, message: err.message, retryable: err.retryable }
  // `invalid_output` is about a model's answer, which a models call doesn't have.
  return { ok: false, code: 'provider_error', message: 'The AI provider sent an answer that could not be read. Try again shortly.', retryable: true }
}

/** An unexpected error as one log line, with the key cut out in case a library quoted the request. */
export function withoutKey(err: unknown, apiKey: string): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  return text.replaceAll(apiKey, '[key]')
}
