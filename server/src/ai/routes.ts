import { Hono } from 'hono'
import { stream } from 'hono/streaming'
import { HttpError, toHttpError } from '../errors'
import { AiJobRequestSchema, describeIssues } from './jobSchema'
import type { AiPorts } from './ports'
import { prepareJob, streamJob, type JobDeps, type PreparedJob } from './runJob'

/** Needs a signed-in `user`, which Track B's auth middleware sets (`AppEnv` fits this). */
export type AiEnv = { Variables: { user: { id: string } } }

export type AiRouteDeps = Omit<JobDeps, 'ports'>

/**
 * The AI module's HTTP routes (C-3). Track B mounts them under `/ai` behind auth and the quota hook (B1.6):
 *   POST /jobs  body: AiJobRequest  →  NDJSON stream of AiStreamEvent, one per line
 * Problems found before the stream starts are plain C-2 ApiError responses; after that they are `error` events.
 */
export function createAiRoutes(ports: AiPorts, deps: AiRouteDeps) {
  const app = new Hono<AiEnv>()

  app.post('/jobs', async (c) => {
    let job: PreparedJob
    try {
      const parsed = AiJobRequestSchema.safeParse(await c.req.json())
      if (!parsed.success) throw new HttpError('invalid_input', describeIssues(parsed.error))
      job = await prepareJob({ id: c.get('user').id }, parsed.data, ports)
    } catch (err) {
      // Answered here so the routes give the same ApiError body standalone and when mounted.
      const known = toHttpError(err)
      if (!known) throw err
      return c.json(known.toBody(), known.status)
    }

    const controller = new AbortController()
    c.req.raw.signal.addEventListener('abort', () => controller.abort(), { once: true })
    c.header('Content-Type', 'application/x-ndjson')
    c.header('Cache-Control', 'no-store')
    return stream(c, async (s) => {
      s.onAbort(() => controller.abort())
      for await (const event of streamJob(job, controller.signal, { ...deps, ports })) {
        if (s.aborted) break
        await s.write(`${JSON.stringify(event)}\n`)
      }
    })
  })

  return app
}
