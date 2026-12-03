import type { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { requireUser } from '../auth'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'
import type { Queue } from '../queue/queue'
import { scheduleThumbnail } from '../thumbnails/job'
import { loadBoard, PostgresBoardRepo, requireBoardRole } from './pgRepo'
import { submitOps } from './submitOps'

/**
 * Board routes (Track B, B1.2):
 *   GET  /boards/:id      → C-2 `BoardWithContent` (viewer and up)
 *   POST /boards/:id/ops  → C-2 `SubmitOpsResult` (editor and up; body is an `OpBatch`)
 * Without a database configured, both answer 503 so a misconfigured deploy is obvious.
 * With a `queue`, every newly applied batch schedules a debounced thumbnail render (B1.7).
 */
export function registerBoardRoutes(app: Hono<AppEnv>, auth: ReturnType<typeof requireUser>, sql: Sql | null, queue: Queue | null = null) {
  const db = () => {
    if (!sql) throw new HttpError('offline', 'the database is not configured on this server', undefined, 503)
    return sql
  }

  app.get('/boards/:id', auth, async (c) => {
    const user = c.get('user')
    const id = c.req.param('id')
    await requireBoardRole(db(), id, user.id, 'viewer')
    return c.json(await loadBoard(db(), id, user.id))
  })

  app.post('/boards/:id/ops', auth, async (c) => {
    const user = c.get('user')
    const id = c.req.param('id')
    await requireBoardRole(db(), id, user.id, 'editor')
    const body = await c.req.json()
    const result = await submitOps({ repo: new PostgresBoardRepo(db(), user.id), userId: user.id }, id, body)
    if (queue && !result.duplicate) {
      // The batch is saved; a missed thumbnail is not worth failing the request over.
      await scheduleThumbnail(queue, id).catch((e) => console.error(`[${c.get('requestId')}] could not schedule thumbnail for board ${id}`, e))
    }
    return c.json(result)
  })
}
