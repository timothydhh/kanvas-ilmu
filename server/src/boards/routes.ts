import type { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { requireUser } from '../auth'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'
import { loadBoard, PostgresBoardRepo, requireBoardRole } from './pgRepo'
import { submitOps } from './submitOps'

/**
 * Board routes (Track B, B1.2):
 *   GET  /boards/:id      → C-2 `BoardWithContent` (viewer and up)
 *   POST /boards/:id/ops  → C-2 `SubmitOpsResult` (editor and up; body is an `OpBatch`)
 * Without a database configured, both answer 503 so a misconfigured deploy is obvious.
 */
export function registerBoardRoutes(app: Hono<AppEnv>, auth: ReturnType<typeof requireUser>, sql: Sql | null) {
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
    return c.json(result)
  })
}
