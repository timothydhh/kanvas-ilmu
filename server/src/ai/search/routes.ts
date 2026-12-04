import type { Hono } from 'hono'
import { z } from 'zod'
import { MAX_SEARCH_QUERY, type SearchRequest } from '../../../../src/shared/ai'
import { LIMITS } from '../../../../src/shared/ops'
import type { Id } from '../../../../src/shared/types'
import { HttpError, toHttpError } from '../../errors'
import { embedderSourceFromEnv, type EmbedderSource } from '../embed/config'
import { EmbeddingCache } from '../embed/vectors'
import { describeIssues } from '../jobSchema'
import type { AiCaller, AiPorts, FileChunk } from '../ports'
import type { AiEnv } from '../routes'
import { search } from './search'
import { wikipediaSearch, type WebSearch } from './wikipedia'

export interface SearchRouteDeps {
  /** As for related nodes: omitted, from the environment; null, words only. */
  embeddings?: EmbedderSource | null
  embeddingCache?: EmbeddingCache
  /** The web lookup. Omitted: Wikipedia, unless AI_WIKIPEDIA=off. null: none. */
  webSearch?: WebSearch | null
  logError?: (message: string, err: unknown) => void
}

const id = z.string().min(1).max(LIMITS.maxIdLength)
export const SearchRequestSchema = z.strictObject({
  projectId: id,
  boardId: id.optional(),
  query: z.preprocess((v) => (typeof v === 'string' ? v.replaceAll('\0', '') : v), z.string().trim().min(1).max(MAX_SEARCH_QUERY)),
  scope: z.union([z.strictObject({ clusterId: id }), z.strictObject({ nodeId: id })]).optional(),
})
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Assert<T extends true> = T
export type SearchMatchesK4 = Assert<Same<z.infer<typeof SearchRequestSchema>, SearchRequest>>

/**
 * POST /search  body: SearchRequest  →  SearchResponse (C-2 `ai.search`, U13). Read access to the board is
 * enough. Starts no job: it calls no model, only embeddings when they are on, and Wikipedia when the course
 * material doesn't cover the query.
 */
export function registerSearchRoutes(app: Hono<AiEnv>, ports: AiPorts, deps: SearchRouteDeps = {}): void {
  const source = deps.embeddings !== undefined ? deps.embeddings : embedderSourceFromEnv(process.env, ports.keys)
  const cache = deps.embeddingCache ?? new EmbeddingCache()
  const web = deps.webSearch !== undefined ? deps.webSearch : process.env.AI_WIKIPEDIA === 'off' ? null : wikipediaSearch()
  const logError = deps.logError ?? ((message: string, err: unknown) => console.error(message, err))

  app.post('/search', async (c) => {
    try {
      const parsed = SearchRequestSchema.safeParse(await c.req.json().catch(() => undefined))
      if (!parsed.success) throw new HttpError('invalid_input', describeIssues(parsed.error))
      const request = parsed.data
      const caller: AiCaller = { id: c.get('user').id }
      const board = request.boardId ? await ports.boards.get(caller, request.boardId, { access: 'read' }) : null
      const chunksOf = async (fileId: Id): Promise<FileChunk[]> => {
        try {
          return (await ports.chunks.list(caller, fileId))?.chunks ?? []
        } catch (err) {
          // A file that is gone or no longer shared just adds nothing.
          if (!(err instanceof HttpError)) logError('search: reading file chunks failed', err)
          return []
        }
      }
      const embedder = board && source ? await source.forCaller(caller) : null
      const body = await search(request, board?.snapshot ?? null, { embedder, cache, chunksOf, web, signal: c.req.raw.signal, logError })
      c.header('Cache-Control', 'no-store')
      return c.json(body)
    } catch (err) {
      const known = toHttpError(err)
      if (!known) throw err
      return c.json(known.toBody(), known.status)
    }
  })
}
