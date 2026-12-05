/**
 * Sign-in for the real C-2 client (B1.1). Supabase Auth runs in the browser (magic link, Google);
 * the server only verifies the access token (B0.2). The client depends on this small interface,
 * so tests use a fake and the Supabase SDK stays in one file.
 */
import { createClient, isAuthRetryableFetchError, type AuthChangeEvent, type Session as SbSession, type SupabaseClient } from '@supabase/supabase-js'
import type { ApiError, Session, Unsubscribe } from '../../shared/api'
import type { RealtimeApi } from '../../shared/realtime'
import { supabaseRealtime } from './realtime'

export type AuthEvent = 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'USER_UPDATED'

export interface AuthAdapter {
  getSession(): Promise<Session | null>
  /**
   * The current access token (refreshed when needed), or null when signed out. Rejects with a
   * retryable `offline` ApiError when a needed refresh failed on the network (still signed in).
   */
  accessToken(): Promise<string | null>
  signInWithEmail(email: string): Promise<void>
  signInWithGoogle(): Promise<void>
  signOut(): Promise<void>
  /**
   * Later changes only: never fires for the session that already exists when you subscribe.
   * Supabase may repeat SIGNED_IN for the same user (tab refocus, other tabs).
   */
  onSessionChange(cb: (session: Session | null, event: AuthEvent) => void): Unsubscribe
  /** The live channel (K6) over the same Supabase client, so it uses the signed-in session. */
  realtime?: RealtimeApi
}

/** C-2 `Session` from a Supabase session. The display name falls back to the email's local part. */
export function toSession(s: SbSession | null): Session | null {
  if (!s?.user) return null
  const meta = (s.user.user_metadata ?? {}) as { full_name?: unknown; name?: unknown; avatar_url?: unknown; picture?: unknown }
  const email = s.user.email ?? ''
  const name = [meta.full_name, meta.name].find((v): v is string => typeof v === 'string' && v.trim() !== '') ?? email.split('@')[0] ?? 'You'
  const avatar = [meta.avatar_url, meta.picture].find((v): v is string => typeof v === 'string' && v !== '')
  return {
    user: { id: s.user.id, email, name, ...(avatar ? { avatarUrl: avatar } : {}) },
    expiresAt: new Date((s.expires_at ?? Math.floor(Date.now() / 1000) + 3600) * 1000).toISOString(),
  }
}

/** Where sign-in links and the Google redirect come back to: the page the user is on. */
const here = () => (typeof location !== 'undefined' ? location.href : undefined)

/**
 * A Supabase Auth error as a C-2 ApiError. Only a rejected address is `invalid_input` (the login screen shows
 * "Enter a valid email address" for that code); Supabase's email rate limit (429, `over_email_send_rate_limit`)
 * is `rate_limited` and a network failure is `offline`, so neither is reported as a bad address.
 */
export function asApiError(error: { message: string; status?: number; code?: string }): ApiError {
  const { message, status, code } = error
  if (status === 429 || code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit') {
    return { kind: 'api_error', code: 'rate_limited', message: 'Too many sign-in emails were sent. Wait a few minutes, then try again.', retryable: true }
  }
  if (isAuthRetryableFetchError(error)) {
    return { kind: 'api_error', code: 'offline', message: "Can't reach the server. Check your connection.", retryable: true }
  }
  if (code === 'validation_failed' || code === 'email_address_invalid' || (status === 400 && /email/i.test(message))) {
    return { kind: 'api_error', code: 'invalid_input', message, retryable: false }
  }
  return { kind: 'api_error', code: 'internal', message, retryable: status === undefined || status >= 500 }
}

export function supabaseAuth(opts: { url: string; anonKey: string; client?: SupabaseClient }): AuthAdapter {
  const sb = opts.client ?? createClient(opts.url, opts.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
  return {
    realtime: supabaseRealtime(sb),
    async getSession() {
      return toSession((await sb.auth.getSession()).data.session)
    },
    async accessToken() {
      const { data, error } = await sb.auth.getSession()
      // A refresh that failed on the network or a 5xx: Supabase keeps the session and retries, so
      // the user is still signed in. Report it as offline (retryable) so writes are kept and retried.
      // Any other error (e.g. a rejected refresh token) means signed out: null.
      if (!data.session && isAuthRetryableFetchError(error)) {
        throw { kind: 'api_error', code: 'offline', message: "Can't reach the server. Check your connection.", retryable: true } satisfies ApiError
      }
      return data.session?.access_token ?? null
    },
    async signInWithEmail(email) {
      const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: here() } })
      if (error) throw asApiError(error)
    },
    async signInWithGoogle() {
      const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: here() } })
      if (error) throw asApiError(error)
    },
    async signOut() {
      // Signing out everywhere needs the network. If it fails, Supabase keeps the local session, so
      // at least clear this device (no network needed): signing out must never silently not happen.
      const { error } = await sb.auth.signOut()
      if (error) await sb.auth.signOut({ scope: 'local' })
    },
    onSessionChange(cb) {
      const { data } = sb.auth.onAuthStateChange((event: AuthChangeEvent, session) => {
        // Supabase replays the current session as INITIAL_SESSION on subscribe; C-2 says
        // onSessionChange fires for later changes only (call getSession for the first value).
        if (event === 'INITIAL_SESSION' || event === 'PASSWORD_RECOVERY' || event === 'MFA_CHALLENGE_VERIFIED') return
        cb(toSession(session), event as AuthEvent)
      })
      return () => data.subscription.unsubscribe()
    },
  }
}
