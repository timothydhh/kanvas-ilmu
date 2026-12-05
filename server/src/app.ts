import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { requestId } from 'hono/request-id'
import { secureHeaders } from 'hono/secure-headers'
import { requireUser, supabaseVerifier } from './auth'
import type { AuthUser, VerifyToken } from './auth'
import { registerBoardRoutes } from './boards/routes'
import { supabaseBroadcaster, type BoardBroadcaster } from './realtime/broadcast'
import { memoryAvatars, supabaseAvatars, type AvatarStore } from './profiles/avatars'
import { registerProfileRoutes } from './profiles/routes'
import { registerCommentRoutes } from './comments/routes'
import { registerProjectRoutes } from './projects/routes'
import { registerSharingRoutes } from './sharing/routes'
import { registerFileRoutes } from './files/routes'
import { enqueueExtractFile } from './ai/extract/task'
import { RENDER_PAGES_TASK } from './files/pages'
import { memoryStorage, supabaseStorage, type ObjectStorage } from './files/storage'
import type { Config } from './config'
import { createPgSql, type Sql } from './db/sql'
import { HttpError, toHttpError } from './errors'
import type { ModelAdapter } from './ai/model'
import { createModelRouter, gatewayConfigFromEnv, isModelRouter, type AdapterFactory, type GatewayConfig, type ModelRouter } from './ai/gateway'
import type { Provider } from './ai/ports'
import { createAiRoutes } from './ai/routes'
import { createPgAiPorts } from './aiPorts/pgPorts'
import { parseSecret } from './keys/crypto'
import { createQueue, type Queue } from './queue/queue'
import { assistantProvider, jobProvider, quotaMiddleware } from './quota/quota'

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
  /** Gateway config for the default router. Defaults to `gatewayConfigFromEnv(process.env)`. */
  aiGateway?: GatewayConfig
  /** Provider adapters for the default router (tests pass fakes). */
  aiAdapters?: Partial<Record<Provider, AdapterFactory>>
  /**
   * The one background job queue for this process (B1.4), built and started in index.ts; others (e.g. the
   * C-4 ports) take this one instead of creating their own. With storage, saves schedule thumbnail renders
   * on it (B1.7). Created here from `sql` when omitted.
   */
  queue?: Queue | null
  /** For quota tests. */
  now?: () => Date
  /** Live channel for saved batches (U25). Defaults to Supabase Realtime when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set; null = off. */
  broadcast?: BoardBroadcaster | null
  /** Profile photos (U17). Defaults to the public Supabase bucket `avatars` when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set; in-memory in development; null = off. */
  avatars?: AvatarStore | null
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
  const broadcast =
    deps.broadcast !== undefined
      ? deps.broadcast
      : config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY
        ? supabaseBroadcaster({ supabaseUrl: config.SUPABASE_URL, serviceRoleKey: config.SUPABASE_SERVICE_ROLE_KEY })
        : null
  registerBoardRoutes(app, auth, sql, storage ? queue : null, broadcast)
  registerProjectRoutes(app, auth, sql, storage)
  registerSharingRoutes(app, auth, sql, config.APP_ORIGIN)
  const avatars =
    deps.avatars !== undefined
      ? deps.avatars
      : config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY
        ? supabaseAvatars({ url: config.SUPABASE_URL, serviceKey: config.SUPABASE_SERVICE_ROLE_KEY })
        : config.NODE_ENV === 'development'
          ? memoryAvatars()
          : null
  registerProfileRoutes(app, auth, sql, avatars)
  registerCommentRoutes(app, auth, sql)
  // Every uploaded document gets its text extracted in the background (C1.2, #125), on the shared queue.
  const extractQueue = queue && sql && storage ? createPgAiPorts({ sql, storage, queue, maxFileBytes: config.MAX_FILE_BYTES }).queue : null
  // Pages are drawn in the background too (#186), so slide cards are ready when someone opens them.
  registerFileRoutes(
    app, auth, sql, storage, config.MAX_FILE_BYTES,
    extractQueue && queue
      ? async (userId, fileId) => {
          await Promise.all([
            enqueueExtractFile(extractQueue, { id: userId }, fileId),
            queue.enqueue({ kind: RENDER_PAGES_TASK, payload: { fileId }, dedupeKey: `pages:${fileId}` }),
          ])
        }
      : undefined,
  )

  // AI (B1.6): Track C's routes behind auth and the quota hook, on the real C-4 ports (B0.10).
  if (sql && storage) {
    const ports = createPgAiPorts({
      sql,
      storage,
      queue: deps.queue ?? createQueue(sql),
      maxFileBytes: config.MAX_FILE_BYTES,
      keySecret: config.PROVIDER_KEY_SECRET ? parseSecret(config.PROVIDER_KEY_SECRET) : undefined,
    })
    const gateway = deps.aiGateway ?? gatewayConfigFromEnv(process.env)
    const model = deps.aiModel ?? createModelRouter({ config: gateway, keys: ports.keys, adapters: deps.aiAdapters })
    // The BYOK skip follows the router: the job's provider, and a key the router could actually use.
    // A fixed adapter (tests, evals) never runs on a user's key unless it names a provider.
    const fixed = isModelRouter(model) ? null : model
    const quota = quotaMiddleware({
      sql,
      limits: {
        monthlyJobs: config.AI_QUOTA_MONTHLY_JOBS,
        monthlyCostUsd: config.AI_QUOTA_MONTHLY_COST_USD,
        ...(config.AI_TRIAL_USERS_SINCE ? { trial: { since: new Date(config.AI_TRIAL_USERS_SINCE), jobs: config.AI_TRIAL_JOBS } } : {}),
      },
      keys: ports.keys,
      providerFor: (body, path) =>
        fixed ? (fixed.provider ?? null) : path.endsWith('/ai/assistant') ? assistantProvider(gateway, body) : jobProvider(gateway, body),
      now: deps.now,
    })
    app.use('/ai/*', auth, quota)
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
