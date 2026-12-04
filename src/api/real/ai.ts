/**
 * Real client for C-3 AI jobs (Track C). Reads the NDJSON body of `POST /ai/jobs` and `POST /ai/assistant` into
 * the AsyncIterable that `KanvasApi.ai.run` and `ai.assistant` return, and keeps the client guarantees in ../../shared/ai.ts:
 *   - The stream always ends with exactly one `done` or `error`, and nothing comes after it.
 *   - Aborting ends it with `error { code: 'cancelled' }`. It never throws, not even for HTTP or network errors.
 *   - Events are yielded as they arrive, so ops sent before an `error` have already been delivered.
 * Browser-safe: fetch, ReadableStream and TextDecoder only. Track B wires it into the real `KanvasApi` with auth.
 */
import type { AiErrorCode, AiJobOutcome, AiJobRequest, AiKeyTestCode, AiKeyTestRequest, AiKeyTestResult, AiStreamEvent, AssistantHistory, AssistantRequest, SearchHit, SearchRequest, SearchResponse } from '../../shared/ai'
import { isApiError, type ApiError, type ApiErrorCode, type KanvasApi } from '../../shared/api'
import type { Id } from '../../shared/types'

export type RealAi = KanvasApi['ai']

export interface RealAiOptions {
  /** Server origin, e.g. `https://api.example.com`. The AI routes are mounted under `/ai`. */
  baseUrl: string
  /** Access token for `Authorization: Bearer`, or null when signed out, which fails the call without a request. May reject with an ApiError. */
  getToken: () => string | null | Promise<string | null>
  /** Defaults to the global fetch. */
  fetch?: typeof fetch
}

type AiErrorEvent = Extract<AiStreamEvent, { type: 'error' }>
type Terminal = Extract<AiStreamEvent, { type: 'done' | 'error' }>

// A Record so adding an event to C-3 fails the type-check here until it is listed.
const EVENT_TYPES = new Set(Object.keys({
  job: true, progress: true, ops: true, warning: true, usage: true,
  message_start: true, message_delta: true, message_end: true, choices: true, action: true,
  sources: true, fact_check: true, done: true, error: true,
} satisfies Record<AiStreamEvent['type'], true>))

/**
 * C-2 codes that have a C-3 counterpart. The rest become `internal`: C-3 has no auth, permission or
 * not-found code, and `provider_auth` means a rejected BYOK key, not the user's session.
 */
const AI_CODE: Partial<Record<ApiErrorCode, AiErrorCode>> = { quota_exceeded: 'quota_exceeded', rate_limited: 'quota_exceeded' }

/** Mirrors the server's defaults (server/src/errors.ts), for error responses without an ApiError body. */
const CODE_BY_STATUS: Record<number, ApiErrorCode> = { 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 422: 'invalid_batch', 429: 'rate_limited' }
const RETRYABLE = new Set<ApiErrorCode>(['conflict', 'rate_limited', 'offline', 'internal'])

// Enough for any ApiError body; a proxy's error page can be far bigger and only its status matters.
const MAX_ERROR_BODY = 64 * 1024
const SIGN_IN_AGAIN = "Couldn't confirm you're signed in. Sign in again."
// What the C-2 client (./client.ts) says when there is no token.
const SIGN_IN = 'Sign in to continue.'

const ABORTED = Symbol('aborted')
/** Marks a getToken failure, so it isn't reported as a network problem. */
class TokenError extends Error {}
const MALFORMED = Symbol('malformed')

const cancelled = (): AiErrorEvent => ({ type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false })
const failed = (message: string): AiErrorEvent => ({ type: 'error', code: 'internal', message, retryable: true })
const toAiError = (e: ApiError): AiErrorEvent => ({ type: 'error', code: AI_CODE[e.code] ?? 'internal', message: e.message, retryable: e.retryable })

function apiError(code: ApiErrorCode, message: string): ApiError {
  return { kind: 'api_error', code, message, retryable: RETRYABLE.has(code) }
}

/** The ApiError in an error response, or one made from its status when the body isn't one (e.g. a proxy's HTML page). */
function readApiError(status: number, body: string): ApiError {
  try {
    const e: unknown = JSON.parse(body)
    if (isApiError(e) && typeof e.code === 'string' && typeof e.message === 'string' && typeof e.retryable === 'boolean') return e
  } catch {
    // Not JSON: fall through to the status.
  }
  const code = CODE_BY_STATUS[status] ?? (status >= 500 ? 'internal' : 'invalid_input')
  return apiError(code, `The server answered with HTTP ${status}.`)
}

/** The start of an error response's body, without downloading all of it. */
async function readErrorBody(response: Response): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      text += decoder.decode(value, { stream: true })
      if (bytes >= MAX_ERROR_BODY) return text
    }
  } catch {
    return text
  } finally {
    reader.cancel().catch(() => {})
  }
}

/** Calls `getToken`, keeping its ApiErrors and marking anything else it throws. */
async function tokenFrom(getToken: RealAiOptions['getToken']): Promise<string | null> {
  try {
    return await getToken()
  } catch (err) {
    if (isApiError(err)) throw err
    throw new TokenError(String(err))
  }
}

/** One NDJSON line. Unknown event types are skipped (null): new events are an additive C-3 change. */
function parseEvent(line: string): AiStreamEvent | null | typeof MALFORMED {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return MALFORMED
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return MALFORMED
  const type = (value as { type?: unknown }).type
  if (typeof type !== 'string') return MALFORMED
  return EVENT_TYPES.has(type) ? (value as AiStreamEvent) : null
}

const isTerminal = (e: AiStreamEvent): e is Terminal => e.type === 'done' || e.type === 'error'

/** The body of a key test answer, or null when it isn't one (e.g. a proxy's page). A newer server's codes pass through. */
function readKeyTestResult(text: string): AiKeyTestResult | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const r = value as { ok?: unknown; code?: unknown; message?: unknown; retryable?: unknown }
  if (r.ok === true) return { ok: true }
  if (r.ok !== false || typeof r.code !== 'string' || typeof r.message !== 'string') return null
  return { ok: false, code: r.code as AiKeyTestCode, message: r.message, retryable: r.retryable === true }
}

/** The body of a history answer, or null when it isn't one (e.g. a proxy's page). Messages are passed on as sent. */
function readSearch(text: string): SearchResponse | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const results = (value as { results?: unknown }).results
  if (!Array.isArray(results)) return null
  const hit = (h: unknown) => typeof h === 'object' && h !== null && typeof (h as SearchHit).title === 'string' && typeof (h as SearchHit).snippet === 'string'
  return { results: results.filter(hit) as SearchHit[] }
}

function readHistory(text: string): AssistantHistory | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const h = value as { conversationId?: unknown; messages?: unknown }
  if (typeof h.conversationId !== 'string' || !Array.isArray(h.messages)) return null
  return value as AssistantHistory
}

/** Resolves once `signal` aborts, so a fetch or read that ignores the signal can't keep the caller waiting. */
function watchAbort(signal: AbortSignal | undefined) {
  let dispose = () => {}
  const promise = new Promise<typeof ABORTED>((resolve) => {
    if (!signal) return
    if (signal.aborted) return resolve(ABORTED)
    const onAbort = () => resolve(ABORTED)
    signal.addEventListener('abort', onAbort, { once: true })
    dispose = () => signal.removeEventListener('abort', onAbort)
  })
  return { race: <T>(p: Promise<T>) => Promise.race([p, promise]), dispose }
}

export function createRealAi(options: RealAiOptions): RealAi {
  const { getToken } = options
  const root = options.baseUrl.replace(/\/+$/, '')
  // Called as a plain function: `options.fetch(...)` would bind `this` to `options`, which browsers reject.
  const fetchImpl = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init))

  const headers = (token: string): Record<string, string> => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` })

  /** POSTs `body` to an NDJSON route and yields its events. */
  async function* stream(path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<AiStreamEvent> {
    const abort = watchAbort(signal)
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    const close = () => {
      abort.dispose()
      // Cancelling stops the download; a reader that already errored rejects, which is fine.
      reader?.cancel().catch(() => {})
      reader = undefined
    }

    /** Yields every event before the terminal one and returns the terminal one. */
    async function* events(): AsyncGenerator<AiStreamEvent, Terminal> {
      if (signal?.aborted) return cancelled()
      let response: Response | typeof ABORTED
      try {
        const token = await abort.race(tokenFrom(getToken))
        if (token === ABORTED) return cancelled()
        // Every AI route needs a token, so a request without one could only get a 401.
        if (token === null) return { type: 'error', code: 'internal', message: SIGN_IN, retryable: false }
        const init: RequestInit = { method: 'POST', headers: { ...headers(token), Accept: 'application/x-ndjson' }, body: JSON.stringify(body), signal }
        response = await abort.race(fetchImpl(`${root}${path}`, init))
      } catch (err) {
        if (signal?.aborted) return cancelled()
        if (isApiError(err)) return toAiError(err)
        // C-3 has no auth code; not retryable, since retrying won't sign the user in.
        if (err instanceof TokenError) return { type: 'error', code: 'internal', message: SIGN_IN_AGAIN, retryable: false }
        return failed("Couldn't reach the server.")
      }
      if (response === ABORTED) return cancelled()

      // Problems found before the stream starts come back as a C-2 ApiError body.
      if (!response.ok) {
        const body = await abort.race(readErrorBody(response))
        if (body === ABORTED || signal?.aborted) return cancelled()
        return toAiError(readApiError(response.status, body))
      }

      if (!response.body) return failed('The response ended before the job finished.')
      reader = response.body.getReader()
      // Stream mode keeps a multi-byte character that a chunk cuts in half until the rest arrives.
      const decoder = new TextDecoder()
      let partial = ''
      for (;;) {
        if (signal?.aborted) return cancelled()
        let chunk: ReadableStreamReadResult<Uint8Array> | typeof ABORTED
        try {
          chunk = await abort.race(reader.read())
        } catch {
          return signal?.aborted ? cancelled() : failed('The connection was lost before the job finished.')
        }
        if (chunk === ABORTED) return cancelled()

        const lines = (chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true })).split('\n')
        lines[0] = partial + lines[0]
        // The last piece may be half a line; at the end of the body it is a final line without '\n'.
        partial = chunk.done ? '' : (lines.pop() ?? '')
        for (const line of lines) {
          if (!line.trim()) continue
          const event = parseEvent(line)
          if (event === MALFORMED) return failed('The server sent a line that is not a valid event.')
          if (event === null) continue
          if (isTerminal(event)) return event
          yield event
          if (signal?.aborted) return cancelled()
        }
        // Proxies can end an NDJSON response cleanly in the middle of a job.
        if (chunk.done) return failed('The response ended before the job finished.')
      }
    }

    try {
      const last = yield* events()
      // Release the connection before handing over the last event: the caller may never call next() again.
      close()
      yield last
    } finally {
      // Also covers a caller that stops early with `break`.
      close()
    }
  }

  /** C-2 `ai.run`. */
  const run = (request: AiJobRequest, signal?: AbortSignal) => stream('/ai/jobs', request, signal)
  /** C-2 `ai.assistant`. */
  const assistant = (request: AssistantRequest, signal?: AbortSignal) => stream('/ai/assistant', request, signal)

  /** Calls an AI route with JSON and returns the successful response. Rejects with an ApiError, like every KanvasApi method. */
  async function call(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    let response: Response
    try {
      const token = await tokenFrom(getToken)
      if (token === null) throw apiError('unauthorized', SIGN_IN)
      const init: RequestInit = method === 'GET' ? { method, headers: headers(token) } : { method, headers: headers(token), body: JSON.stringify(body) }
      response = await fetchImpl(`${root}${path}`, signal ? { ...init, signal } : init)
    } catch (err) {
      if (isApiError(err)) throw err
      // A search the user typed past: the caller ignores it, so it mustn't look like being offline.
      if (signal?.aborted) throw err
      if (err instanceof TokenError) throw { ...apiError('unauthorized', SIGN_IN_AGAIN), retryable: false }
      throw apiError('offline', "Couldn't reach the server.")
    }
    if (!response.ok) throw readApiError(response.status, await readErrorBody(response))
    return response
  }

  /** C-2 `ai.reportOutcome`. */
  async function reportOutcome(jobId: Id, outcome: AiJobOutcome): Promise<void> {
    await call('POST', `/ai/jobs/${encodeURIComponent(jobId)}/outcome`, outcome)
  }

  /** C-2 `ai.testKey`. A key that fails the check resolves `{ ok: false }`; only a failed call rejects. */
  async function testKey(request: AiKeyTestRequest): Promise<AiKeyTestResult> {
    const response = await call('POST', '/ai/keys/test', request)
    let text: string
    try {
      text = await response.text()
    } catch {
      throw apiError('offline', "Couldn't reach the server.")
    }
    const result = readKeyTestResult(text)
    if (!result) throw apiError('internal', 'The server sent an answer that is not a key test result.')
    return result
  }

  /** C-2 `ai.history`. */
  async function history(boardId: Id, conversationId: Id): Promise<AssistantHistory> {
    const response = await call('GET', `/ai/boards/${encodeURIComponent(boardId)}/conversations/${encodeURIComponent(conversationId)}`)
    let text: string
    try {
      text = await response.text()
    } catch {
      throw apiError('offline', "Couldn't reach the server.")
    }
    const result = readHistory(text)
    if (!result) throw apiError('internal', 'The server sent an answer that is not a chat history.')
    return result
  }

  async function search(request: SearchRequest, signal?: AbortSignal): Promise<SearchResponse> {
    const response = await call('POST', '/ai/search', request, signal)
    let text: string
    try {
      text = await response.text()
    } catch (err) {
      if (signal?.aborted) throw err
      throw apiError('offline', "Couldn't reach the server.")
    }
    const result = readSearch(text)
    if (!result) throw apiError('internal', 'The server sent an answer that is not search results.')
    return result
  }

  return { run, assistant, history, search, reportOutcome, testKey }
}
