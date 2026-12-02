import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { requestId } from 'hono/request-id'
import { secureHeaders } from 'hono/secure-headers'
import type { Config } from './config'
import { HttpError, toHttpError } from './errors'

export type AppEnv = { Variables: { requestId: string } }

/** Builds the HTTP app. Kept free of `listen` so tests can call `app.request()` directly. */
export function createApp(config: Config) {
  const app = new Hono<AppEnv>()
  const startedAt = Date.now()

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
