import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ApiError, ApiErrorCode } from '../../src/shared/api'
import type { BatchError } from '../../src/shared/ops'

export type { ApiError, ApiErrorCode }

const STATUS: Record<ApiErrorCode, ContentfulStatusCode> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  invalid_input: 400,
  invalid_batch: 422,
  conflict: 409,
  rate_limited: 429,
  quota_exceeded: 429,
  offline: 503,
  internal: 500,
}

const RETRYABLE = new Set<ApiErrorCode>(['conflict', 'rate_limited', 'offline', 'internal'])

/** Throw from a route handler; the error handler turns it into an ApiError body (C-2). */
export class HttpError extends Error {
  readonly status: ContentfulStatusCode

  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly batchErrors?: BatchError[],
    /** Override the default status for this code (e.g. 413 for an oversized body). */
    status?: ContentfulStatusCode,
    /** Override whether the client should retry (e.g. a `conflict` that can never succeed). */
    public readonly retryable?: boolean,
  ) {
    super(message)
    this.name = 'HttpError'
    this.status = status ?? STATUS[code]
  }

  toBody(): ApiError {
    const body: ApiError = { kind: 'api_error', code: this.code, message: this.message, retryable: this.retryable ?? RETRYABLE.has(this.code) }
    if (this.batchErrors) body.batchErrors = this.batchErrors
    return body
  }
}

/** Maps any thrown value to an HttpError. Returns null for unexpected errors (→ 500). */
export function toHttpError(err: unknown): HttpError | null {
  if (err instanceof HttpError) return err
  // Request.json() on a malformed body. A client bug, not something to retry.
  if (err instanceof SyntaxError) return new HttpError('invalid_input', 'request body is not valid JSON')
  if (err instanceof HTTPException) {
    const s = err.status
    const code: ApiErrorCode =
      s === 401 ? 'unauthorized' : s === 403 ? 'forbidden' : s === 404 ? 'not_found' : s === 429 ? 'rate_limited' : s >= 500 ? 'internal' : 'invalid_input'
    return new HttpError(code, err.message || 'bad request', undefined, s as ContentfulStatusCode)
  }
  return null
}
