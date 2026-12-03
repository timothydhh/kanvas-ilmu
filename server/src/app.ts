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
import { registerFileRoutes } from './files/routes'
import { memoryStorage, supabaseStorage, type ObjectStorage } from './files/storage'
import type { Config } from './config'
import { createPgSql, type Sql } from './db/sql'
import { HttpError, toHttpError } from './errors'
import type { Queue } from './queue/queue'

export type AppEnv = { Variables: { requestId: string; user: AuthUser } }

export interface AppDeps {
  /** Token verifier. Defaults to Supabase from config; null = sign-in not configured. */
  verifyToken?: VerifyToken | null
  /** Database. Defaults to a pool on `DATABASE_URL`; null = not configured (board routes answer 503). */
  sql?: Sql | null
  /** File storage. Defaults to Supabase Storage when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set; in-memory in development; null otherwise. */
  storage?: ObjectStorage | null
  /** The one background job queue for this process (B1.4), built and started in index.ts; others (e.g. the C-4 ports) take this one instead of creating their own. With storage, saves schedule thumbnail renders on it (B1.7). */
  queue?: Queue | null
}

/** Supabase Storage when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set; in-memory in development; null otherwise. */
export function defaultStorage(config: Config): ObjectStorage | null {
  return config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY
    ? supabaseStorage({ url: config.SUPABASE_URL, serviceKey: config.SUPABASE_SERVICE_ROLE_KEY, bucket: config.STORAGE_BUCKET })
    : config.NODE_ENV === 'development'
      ? memoryStorage()
      : null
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
  const storage = deps.storage !== undefined ? deps.storage : defaultStorage(config)
  const queue = deps.queue ?? null

  app.use('*', requestId())
  app.use('*', secureHeaders())
  app.use(
    '*',
    cors({
      origin: (origin) => (config.CORS_ORIGINS.includes(origin) ? origin : null),
      allowHeaders: ['Authorization', 'Content-Type'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      maxAge: 600,
    }),
  )
  // Default body cap for JSON; file uploads get their own, larger one (plus multipart overhead).
  const tooBig = (max: number) => () => {
    throw new HttpError('invalid_input', `request body is larger than ${max} bytes`, undefined, 413)
  }
  const jsonLimit = bodyLimit({ maxSize: config.MAX_BODY_BYTES, onError: tooBig(config.MAX_BODY_BYTES) })
  const uploadLimit = bodyLimit({ maxSize: config.MAX_FILE_BYTES + 1024 * 1024, onError: tooBig(config.MAX_FILE_BYTES) })
  app.use('*', (c, next) => (c.req.method === 'POST' && /^\/projects\/[^/]+\/files$/.test(c.req.path) ? uploadLimit(c, next) : jsonLimit(c, next)))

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

  // Thumbnail jobs only have a handler when storage exists (index.ts), so only schedule them then.
  registerBoardRoutes(app, auth, sql, storage ? queue : null)
  registerProjectRoutes(app, auth, sql, storage)
  registerSharingRoutes(app, auth, sql, config.APP_ORIGIN)
  registerFileRoutes(app, auth, sql, storage, config.MAX_FILE_BYTES)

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
