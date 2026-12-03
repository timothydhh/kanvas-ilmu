import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { requestId } from 'hono/request-id'
import { secureHeaders } from 'hono/secure-headers'
import { requireUser, supabaseVerifier } from './auth'
import type { AuthUser, VerifyToken } from './auth'
import { registerBoardRoutes } from './boards/routes'
import { registerProjectRoutes } from './projects/routes'
import { registerSharingRoutes } from './sharing/routes'
import type { Config } from './config'
import { createPgSql, type Sql } from './db/sql'
import { HttpError, toHttpError } from './errors'

export type AppEnv = { Variables: { requestId: string; user: AuthUser } }

export interface AppDeps {
  /** Token verifier. Defaults to Supabase from config; null = sign-in not configured. */
  verifyToken?: VerifyToken | null
  /** Database. Defaults to a pool on `DATABASE_URL`; null = not configured (board routes answer 503). */
  sql?: Sql | null
}

function defaultVerifier(config: Config): VerifyToken | null {
  if (!config.SUPABASE_URL) return null
  const keys = config.SUPABASE_JWT_SECRET ? new TextEncoder().encode(config.SUPABASE_JWT_SECRET) : undefined
  return supabaseVerifier({ supabaseUrl: config.SUPABASE_URL, keys })
}

/** Builds the HTTP app. Kept free of `listen` so tests can call `app.request()` directly. */
export function createApp(config: Config, deps: AppDeps = {}) {
  const app = new Hono<AppEnv>()
  const startedAt = Date.now()
  const verify = deps.verifyToken !== undefined ? deps.verifyToken : defaultVerifier(config)
  const auth = requireUser(verify)
  const sql = deps.sql !== undefined ? deps.sql : config.DATABASE_URL ? createPgSql(config.DATABASE_URL) : null

  app.use('*', requestId())
  app.use('*', secureHeaders())
  app.use(
    '*',
    cors({
      origin: (origin) => (config.CORS_ORIGINS.includes(origin) ? origin : null),
      allowHeaders: ['Authorization', 'Content-Type'],
      allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      maxAge: 600,
    }),
  )
  app.use(
    '*',
    bodyLimit({
      maxSize: config.MAX_BODY_BYTES,
      onError: () => {
        throw new HttpError('invalid_input', `request body is larger than ${config.MAX_BODY_BYTES} bytes`, undefined, 413)
      },
    }),
  )

  app.get('/health', (c) =>
    c.json({
      status: 'ok',
      version: config.GIT_SHA,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    }),
  )

  /** The signed-in user. Lets the client confirm its session works end to end. */
  app.get('/me', auth, (c) => {
    const { id, email } = c.get('user')
    return c.json({ id, email })
  })

  registerBoardRoutes(app, auth, sql)
  registerProjectRoutes(app, auth, sql)
  registerSharingRoutes(app, auth, sql, config.APP_ORIGIN)

  app.notFound((c) => c.json(new HttpError('not_found', `no route for ${c.req.method} ${c.req.path}`).toBody(), 404))

  app.onError((err, c) => {
    const known = toHttpError(err)
    if (known) return c.json(known.toBody(), known.status)
    // Unexpected: log with the request id, never leak internals to the client.
    console.error(`[${c.get('requestId')}]`, err)
    return c.json(new HttpError('internal', 'something went wrong').toBody(), 500)
  })

  return app
}
