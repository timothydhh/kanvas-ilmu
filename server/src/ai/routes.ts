import { Hono, type Context } from 'hono'
import { stream } from 'hono/streaming'
import type { AiKeyTestRequest, AiStreamEvent, AssistantHistory } from '../../../src/shared/ai'
import { HttpError, toHttpError } from '../errors'
import { EmbeddingCache } from './embed/vectors'
import { registerSearchRoutes, type SearchRouteDeps } from './search/routes'
import { DEFAULT_KEY_CHECKERS, isModelRouter, type ModelRouter } from './gateway'
import { LIMITS } from '../../../src/shared/ops'
import { AiJobOutcomeSchema, AiJobRequestSchema, AssistantRequestSchema, describeIssues } from './jobSchema'
import type { ModelAdapter } from './model'
import { AiKeyTestRequestSchema, unsupportedProvider, withoutKey, type KeyChecker } from './keyCheck'
import type { AiPorts, Provider } from './ports'
import { prepareJob, streamJob, type JobDeps, type PreparedJob } from './runJob'
import { registerEmbeddingRoutes, type EmbeddingRouteDeps } from './embed/routes'
import { HISTORY_LIMIT, prepareAssistant, streamAssistant, toAssistantMessage, type PreparedAssistant } from './assistant/run'

/** Needs a signed-in `user`, which Track B's auth middleware sets (`AppEnv` fits this). */
export type AiEnv = { Variables: { user: { id: string } } }

/** `model` is one fixed adapter (tests, evals) or a router that picks one per job. */
export type AiRouteDeps = Omit<JobDeps, 'ports' | 'model'> & {
  model: ModelAdapter | ModelRouter
  /** BYOK key checks per provider. Defaults to the real ones; tests pass stubs. */
  keyCheckers?: Partial<Record<Provider, KeyChecker>>
} & EmbeddingRouteDeps &
  Pick<SearchRouteDeps, 'webSearch'>

/**
 * The AI module's HTTP routes (C-3). Track B mounts them under `/ai` behind auth and the quota hook (B1.6):
 *   POST /jobs  body: AiJobRequest  →  NDJSON stream of AiStreamEvent, one per line
 *   POST /assistant  body: AssistantRequest  →  the same stream, for the job the message was routed to (U11)
 *   GET /boards/:boardId/conversations/:conversationId  →  AssistantHistory (C-2 `ai.history`, U11)
 *   POST /jobs/:jobId/outcome  body: AiJobOutcome  →  204 (C-2 `ai.reportOutcome`)
 *   POST /keys/test  body: AiKeyTestRequest  →  AiKeyTestResult (C-2 `ai.testKey`)
 *   GET /boards/:boardId/nodes/:nodeId/related  →  RelatedNodesResponse (C2.2, embed/routes.ts)
 *   POST /search  body: SearchRequest  →  SearchResponse (C-2 `ai.search`, U13, search/routes.ts)
 * Problems found before the stream starts are plain C-2 ApiError responses; after that they are `error` events.
 */
export function createAiRoutes(ports: AiPorts, deps: AiRouteDeps) {
  const app = new Hono<AiEnv>()
  const modelFor = async (job: PreparedJob) => (isModelRouter(deps.model) ? await deps.model.forJob(job.caller, job.request) : deps.model)
  /** Answered here so the routes give the same ApiError body standalone and when mounted. */
  const refuse = (c: Context<AiEnv>, err: unknown) => {
    const known = toHttpError(err)
    if (!known) throw err
    return c.json(known.toBody(), known.status)
  }
  /** Sends the events as NDJSON, one per line, and stops the job when the client goes away. */
  const ndjson = (c: Context<AiEnv>, events: (signal: AbortSignal) => AsyncIterable<AiStreamEvent>) => {
    const controller = new AbortController()
    c.req.raw.signal.addEventListener('abort', () => controller.abort(), { once: true })
    c.header('Content-Type', 'application/x-ndjson')
    c.header('Cache-Control', 'no-store')
    return stream(c, async (s) => {
      s.onAbort(() => controller.abort())
      for await (const event of events(controller.signal)) {
        if (s.aborted) break
        await s.write(`${JSON.stringify(event)}\n`)
      }
    })
  }

  // Related nodes by meaning (C2.2), and search (U13), sharing one cache of vectors. Embeddings are off unless AI_EMBEDDING_MODEL is set.
  const shared = { ...deps, embeddingCache: deps.embeddingCache ?? new EmbeddingCache() }
  registerEmbeddingRoutes(app, ports, shared)
  registerSearchRoutes(app, ports, shared)

  app.post('/jobs', async (c) => {
    let job: PreparedJob
    let model: ModelAdapter
    try {
      const parsed = AiJobRequestSchema.safeParse(await c.req.json())
      if (!parsed.success) throw new HttpError('invalid_input', describeIssues(parsed.error))
      job = await prepareJob({ id: c.get('user').id }, parsed.data, ports)
      model = await modelFor(job)
    } catch (err) {
      return refuse(c, err)
    }
    return ndjson(c, (signal) => streamJob(job, signal, { ...deps, model, ports }))
  })

  // The chat window (U11): one message, routed to a job by rules, with the conversation kept for history.
  app.post('/assistant', async (c) => {
    let prepared: PreparedAssistant
    let model: ModelAdapter
    try {
      const parsed = AssistantRequestSchema.safeParse(await c.req.json())
      if (!parsed.success) throw new HttpError('invalid_input', describeIssues(parsed.error))
      prepared = await prepareAssistant({ id: c.get('user').id }, parsed.data, ports)
      model = await modelFor(prepared.job)
    } catch (err) {
      return refuse(c, err)
    }
    return ndjson(c, (signal) => streamAssistant(prepared, signal, { ...deps, model, ports }))
  })

  // The chat window after a reload (U11). Conversations are private, so another user's is a 404 like a missing one.
  app.get('/boards/:boardId/conversations/:conversationId', async (c) => {
    try {
      const caller = { id: c.get('user').id }
      const { boardId, conversationId } = c.req.param()
      if (boardId.length > LIMITS.maxIdLength || conversationId.length > LIMITS.maxIdLength) throw new HttpError('not_found', 'conversation not found')
      const conversation = await ports.conversations.get(caller, conversationId)
      if (conversation.boardId !== boardId) throw new HttpError('not_found', 'conversation not found')
      const messages = await ports.conversations.recentMessages(caller, conversationId, HISTORY_LIMIT)
      const history: AssistantHistory = { conversationId, messages: messages.map(toAssistantMessage) }
      return c.json(history)
    } catch (err) {
      return refuse(c, err)
    }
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

  // BYOK (C2.1): checks a key before the user saves it. Saves nothing, and the key appears in no answer or log.
  app.post('/keys/test', async (c) => {
    let request: AiKeyTestRequest
    try {
      const parsed = AiKeyTestRequestSchema.safeParse(await c.req.json())
      if (!parsed.success) throw new HttpError('invalid_input', describeIssues(parsed.error))
      request = parsed.data
    } catch (err) {
      const known = toHttpError(err)
      if (!known) throw err
      return c.json(known.toBody(), known.status)
    }
    const { provider, apiKey, model } = request
    const check = (deps.keyCheckers ?? DEFAULT_KEY_CHECKERS)[provider]
    if (!check) return c.json(unsupportedProvider(provider))
    const signal = c.req.raw.signal
    try {
      return c.json(await check(apiKey, { model, signal }))
    } catch (err) {
      // Checkers answer every provider failure, so this is an abort (nobody is waiting) or a bug.
      if (!signal.aborted) (deps.logError ?? ((m, e) => console.error(m, e)))('key test failed', withoutKey(err, apiKey))
      return c.json(new HttpError('internal', 'Could not check the key. Try again shortly.').toBody(), 500)
    }
  })

  return app
}
