import { createMiddleware } from 'hono/factory'
import { createRemoteJWKSet, errors, jwtVerify } from 'jose'
import type { JWTVerifyGetKey } from 'jose'
import { HttpError } from './errors'

/** The signed-in user, as proven by a Supabase access token. */
export interface AuthUser {
  id: string
  email: string | null
  /** The raw access token, for calling Supabase on the user's behalf (RLS applies). */
  token: string
}

/** Turns a bearer token into a user, or throws HttpError('unauthorized'). */
export type VerifyToken = (token: string) => Promise<AuthUser>

export interface SupabaseVerifierOptions {
  /** e.g. https://abcd.supabase.co */
  supabaseUrl: string
  /** Override key lookup (tests). Defaults to the project's JWKS endpoint. */
  keys?: JWTVerifyGetKey | Uint8Array
}

/**
 * Verifies Supabase Auth access tokens.
 *
 * Default: asymmetric signing keys from `<project>/auth/v1/.well-known/jwks.json`
 * (cached by jose). A legacy HS256 project can pass its JWT secret as `keys`.
 *
 * Only real signed-in users pass: `role` must be `authenticated`. Supabase's
 * anon and service_role API keys are also JWTs from the same issuer, and must
 * never be accepted as a user.
 */
export function supabaseVerifier({ supabaseUrl, keys }: SupabaseVerifierOptions): VerifyToken {
  const base = supabaseUrl.replace(/\/+$/, '')
  const issuer = `${base}/auth/v1`
  const key = keys ?? createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`))

  return async (token) => {
    let payload
    try {
      ;({ payload } =
        key instanceof Uint8Array
          ? await jwtVerify(token, key, { issuer, audience: 'authenticated', algorithms: ['HS256'] })
          : await jwtVerify(token, key, { issuer, audience: 'authenticated', algorithms: ['ES256', 'RS256'] }))
    } catch (err) {
      if (err instanceof errors.JWTExpired) throw new HttpError('unauthorized', 'session expired')
      throw new HttpError('unauthorized', 'invalid access token')
    }
    if (payload.role !== 'authenticated') throw new HttpError('unauthorized', 'not a user session')
    if (typeof payload.sub !== 'string' || payload.sub.length === 0) throw new HttpError('unauthorized', 'invalid access token')
    return { id: payload.sub, email: typeof payload.email === 'string' ? payload.email : null, token }
  }
}

export type AuthEnv = { Variables: { user: AuthUser } }

/**
 * Requires `Authorization: Bearer <token>` and sets `c.var.user`.
 * Without a verifier (auth not configured), every protected route answers 401.
 */
export function requireUser(verify: VerifyToken | null) {
  return createMiddleware<AuthEnv>(async (c, next) => {
    if (!verify) throw new HttpError('unauthorized', 'sign-in is not configured on this server')
    const header = c.req.header('Authorization') ?? ''
    const match = /^Bearer\s+(\S+)$/i.exec(header)
    if (!match) throw new HttpError('unauthorized', 'missing bearer token')
    c.set('user', await verify(match[1]))
    await next()
  })
}
