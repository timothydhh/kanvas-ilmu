import type { ContentfulStatusCode } from 'hono/utils/http-status'

/**
 * Error body for every failed request. Mirrors `ApiError` in
 * src/shared/api.ts (contract C-2, PR #4). Switch to importing it from
 * src/shared once that PR is merged.
 */
export type ApiErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'invalid_input'
  | 'invalid_batch'
  | 'conflict'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'offline'
  | 'internal'

export interface ApiErrorBody {
  kind: 'api_error'
  code: ApiErrorCode
  message: string
  retryable: boolean
  /** Extra detail, e.g. validation issues. */
  issues?: unknown[]
}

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

/** Throw from a route handler; the error handler turns it into an ApiErrorBody. */
export class HttpError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly issues?: unknown[],
  ) {
    super(message)
    this.name = 'HttpError'
  }

  get status(): ContentfulStatusCode {
    return STATUS[this.code]
  }

  toBody(): ApiErrorBody {
    const body: ApiErrorBody = { kind: 'api_error', code: this.code, message: this.message, retryable: RETRYABLE.has(this.code) }
    if (this.issues) body.issues = this.issues
    return body
  }
}
