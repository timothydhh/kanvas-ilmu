import { Hono } from 'hono'
import { stream } from 'hono/streaming'
import { HttpError, toHttpError } from '../errors'
import { isModelRouter, type ModelRouter } from './gateway'
import { LIMITS } from '../../../src/shared/ops'
import { AiJobOutcomeSchema, AiJobRequestSchema, describeIssues } from './jobSchema'
import type { ModelAdapter } from './model'
import type { AiPorts } from './ports'
import { prepareJob, streamJob, type JobDeps, type PreparedJob } from './runJob'
import { registerEmbeddingRoutes, type EmbeddingRouteDeps } from './embed/routes'

/** Needs a signed-in `user`, which Track B's auth middleware sets (`AppEnv` fits this). */
export type AiEnv = { Variables: { user: { id: string } } }

/** `model` is one fixed adapter (tests, evals) or a router that picks one per job. */
export type AiRouteDeps = Omit<JobDeps, 'ports' | 'model'> & { model: ModelAdapter | ModelRouter } & EmbeddingRouteDeps

/**
 * The AI module's HTTP routes (C-3). Track B mounts them under `/ai` behind auth and the quota hook (B1.6):
 *   POST /jobs  body: AiJobRequest  →  NDJSON stream of AiStreamEvent, one per line
 *   POST /jobs/:jobId/outcome  body: AiJobOutcome  →  204 (C-2 `ai.reportOutcome`)
 *   GET /boards/:boardId/nodes/:nodeId/related  →  RelatedNodesResponse (C2.2, embed/routes.ts)
 * Problems found before the stream starts are plain C-2 ApiError responses; after that they are `error` events.
 */
export function createAiRoutes(ports: AiPorts, deps: AiRouteDeps) {
  const app = new Hono<AiEnv>()

  // Related nodes by meaning (C2.2). Embeddings are off unless AI_EMBEDDING_MODEL is set.
  registerEmbeddingRoutes(app, ports, deps)

  app.post('/jobs', async (c) => {
    let job: PreparedJob
    let model: ModelAdapter
    try {
      const parsed = AiJobRequestSchema.safeParse(await c.req.json())
      if (!parsed.success) throw new HttpError('invalid_input', describeIssues(parsed.error))
      job = await prepareJob({ id: c.get('user').id }, parsed.data, ports)
      model = isModelRouter(deps.model) ? await deps.model.forJob(job.caller, job.request) : deps.model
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
      for await (const event of streamJob(job, controller.signal, { ...deps, model, ports })) {
        if (s.aborted) break
        await s.write(`${JSON.stringify(event)}\n`)
      }
    })
  })

  // What the user did with a proposal, for the acceptance-rate metric (PRD §8.5, §12). Makes no model call.
  app.post('/jobs/:jobId/outcome', async (c) => {
    try {
      const parsed = AiJobOutcomeSchema.safeParse(await c.req.json())
      if (!parsed.success) throw new HttpError('invalid_input', describeIssues(parsed.error))
      const jobId = c.req.param('jobId')
      // No job has an id this long, and the port need not see one.
      if (jobId.length > LIMITS.maxIdLength) throw new HttpError('not_found', 'job not found')
      await ports.jobs.recordOutcome({ id: c.get('user').id }, jobId, parsed.data)
      return c.body(null, 204)
    } catch (err) {
      const known = toHttpError(err)
      if (!known) throw err
      return c.json(known.toBody(), known.status)
    }
  })

  return app
}
