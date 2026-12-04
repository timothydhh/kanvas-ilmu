import type { Hono } from 'hono'
import type { RelatedNodesResponse } from '../../../../src/shared/ai'
import { LIMITS } from '../../../../src/shared/ops'
import type { BoardSnapshot, Id } from '../../../../src/shared/types'
import { HttpError, toHttpError } from '../../errors'
import { ModelError } from '../model'
import type { AiCaller, AiPorts } from '../ports'
import type { AiEnv } from '../routes'
import { embedderSourceFromEnv, type EmbedderSource } from './config'
import { relatedByKeywords } from './keywords'
import { RELATED_DEFAULTS, relatedNodes } from './related'
import { EmbeddingCache } from './vectors'

export interface EmbeddingRouteDeps {
  /** Who embeds for a caller. Omitted: from the environment (AI_EMBEDDING_MODEL, see embed/config.ts). null: embeddings off. */
  embeddings?: EmbedderSource | null
  /** Vectors kept between requests. Default: one per app, 32 MB. */
  embeddingCache?: EmbeddingCache
  /** Provider failures that fell back to keywords. */
  logError?: (message: string, err: unknown) => void
}

const MAX_LIMIT = 20

/**
 * GET /boards/:boardId/nodes/:nodeId/related?limit=8  →  RelatedNodesResponse (C2.2, PRD D7).
 * Read access is enough: it only reads the board. With embeddings off for the caller (no AI_EMBEDDING_MODEL, or
 * no key) or a provider failure, it answers by shared words instead (`method: 'keywords'`), so the list still
 * works; a failure is logged, not shown. Not a job: nothing goes to `ai_jobs` and the quota hook doesn't count it.
 */
export function registerEmbeddingRoutes(app: Hono<AiEnv>, ports: AiPorts, deps: EmbeddingRouteDeps = {}): void {
  // Read once at startup, so a malformed AI_EMBEDDING_MODEL fails there.
  const source = deps.embeddings !== undefined ? deps.embeddings : embedderSourceFromEnv(process.env, ports.keys)
  const cache = deps.embeddingCache ?? new EmbeddingCache()
  const logError = deps.logError ?? ((message: string, err: unknown) => console.error(message, err))

  app.get('/boards/:boardId/nodes/:nodeId/related', async (c) => {
    try {
      const boardId = c.req.param('boardId')
      const nodeId = c.req.param('nodeId')
      const limit = parseLimit(c.req.query('limit'))
      // No board has an id this long, and the port need not see one.
      if (boardId.length > LIMITS.maxIdLength) throw new HttpError('not_found', 'board not found')
      const caller = { id: c.get('user').id }
      const { snapshot } = await ports.boards.get(caller, boardId, { access: 'read' })
      if (!snapshot.nodes.some((n) => n.id === nodeId)) throw new HttpError('not_found', `node ${nodeId} not found`)

      const body = await related(snapshot, nodeId, caller, limit, c.req.raw.signal)
      c.header('Cache-Control', 'no-store')
      return c.json(body)
    } catch (err) {
      // Answered here so the route gives the same ApiError body standalone and when mounted.
      const known = toHttpError(err)
      if (!known) throw err
      return c.json(known.toBody(), known.status)
    }
  })

  async function related(snapshot: BoardSnapshot, nodeId: Id, caller: AiCaller, limit: number, signal: AbortSignal): Promise<RelatedNodesResponse> {
    const embedder = source ? await source.forCaller(caller) : null
    if (embedder) {
      try {
        const result = await relatedNodes(snapshot, nodeId, embedder, { limit, cache, signal })
        return { nodeId, related: result.related, method: 'embeddings' }
      } catch (err) {
        // A client that left needs no answer, and a cheap keyword one is simplest.
        if (!(err instanceof ModelError) && !signal.aborted) throw err
        if (err instanceof ModelError) logError('related nodes: embeddings failed, answered by keywords', err)
      }
    }
    return { nodeId, related: relatedByKeywords(snapshot, nodeId, { limit }), method: 'keywords' }
  }
}

function parseLimit(value: string | undefined): number {
  if (value === undefined) return RELATED_DEFAULTS.limit
  const n = Number(value)
  if (!/^\d+$/.test(value) || n < 1 || n > MAX_LIMIT) throw new HttpError('invalid_input', `limit must be a whole number from 1 to ${MAX_LIMIT}`)
  return n
}
