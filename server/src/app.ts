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
import type { ModelAdapter } from './ai/model'
import { createModelRouter, gatewayConfigFromEnv, type ModelRouter } from './ai/gateway'
import { createAiRoutes } from './ai/routes'
import { createPgAiPorts } from './aiPorts/pgPorts'
import { parseSecret } from './keys/crypto'
import { createQueue } from './queue/queue'
import { quotaMiddleware } from './quota/quota'

export type AppEnv = { Variables: { requestId: string; user: AuthUser } }

export interface AppDeps {
  /** Token verifier. Defaults to Supabase from config; null = sign-in not configured. */
  verifyToken?: VerifyToken | null
  /** Database. Defaults to a pool on `DATABASE_URL`; null = not configured (board routes answer 503). */
  sql?: Sql | null
  /** File storage. Defaults to Supabase Storage when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set; in-memory in development; null otherwise. */
  storage?: ObjectStorage | null
  /** The model (or router) AI jobs use. Defaults to the gateway router from env (AI_MODEL, ANTHROPIC_API_KEY, …). */
  aiModel?: ModelAdapter | ModelRouter
  /** For quota tests. */
  now?: () => Date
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
  const storage =
    deps.storage !== undefined
      ? deps.storage
      : config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY
        ? supabaseStorage({ url: config.SUPABASE_URL, serviceKey: config.SUPABASE_SERVICE_ROLE_KEY, bucket: config.STORAGE_BUCKET })
        : config.NODE_ENV === 'development'
          ? memoryStorage()
          : null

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

  registerBoardRoutes(app, auth, sql)
  registerProjectRoutes(app, auth, sql)
  registerSharingRoutes(app, auth, sql, config.APP_ORIGIN)
  registerFileRoutes(app, auth, sql, storage, config.MAX_FILE_BYTES)

  // AI (B1.6): Track C's routes behind auth and the quota hook, on the real C-4 ports (B0.10).
  if (sql && storage) {
    const ports = createPgAiPorts({
      sql,
      storage,
      queue: createQueue(sql),
      maxFileBytes: config.MAX_FILE_BYTES,
      keySecret: config.PROVIDER_KEY_SECRET ? parseSecret(config.PROVIDER_KEY_SECRET) : undefined,
    })
    const model = deps.aiModel ?? createModelRouter({ config: gatewayConfigFromEnv(process.env), keys: ports.keys })
    app.use('/ai/*', auth, quotaMiddleware(sql, { monthlyJobs: config.AI_QUOTA_MONTHLY_JOBS, monthlyCostUsd: config.AI_QUOTA_MONTHLY_COST_USD }, deps.now))
    app.route('/ai', createAiRoutes(ports, { model }))
  } else {
    app.all('/ai/*', auth, () => {
      throw new HttpError('offline', 'AI is not configured on this server', undefined, 503)
    })
  }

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
