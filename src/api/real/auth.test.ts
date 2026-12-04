import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { asApiError } from './auth'

describe('asApiError (Supabase Auth → C-2)', () => {
  it('reports the email rate limit as rate_limited, not as a bad address', () => {
    const e = asApiError(new AuthApiError('email rate limit exceeded', 429, 'over_email_send_rate_limit'))
    expect(e).toMatchObject({ code: 'rate_limited', retryable: true })
  })

  it('reports a rejected address as invalid_input', () => {
    const e = asApiError(new AuthApiError('Unable to validate email address: invalid format', 400, 'validation_failed'))
    expect(e).toMatchObject({ code: 'invalid_input', retryable: false })
  })

  it('reports a network failure as offline', () => {
    expect(asApiError(new AuthRetryableFetchError('Failed to fetch', 0))).toMatchObject({ code: 'offline', retryable: true })
  })

  it('reports anything else as internal, not as a bad address', () => {
    expect(asApiError(new AuthApiError('provider is not enabled', 400, 'provider_disabled')).code).toBe('internal')
    expect(asApiError(new AuthApiError('upstream down', 503, undefined)).retryable).toBe(true)
  })
})
