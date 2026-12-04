import type { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { requireUser } from '../auth'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'
import type { Queue } from '../queue/queue'
import type { BoardBroadcaster } from '../realtime/broadcast'
import { scheduleThumbnail } from '../thumbnails/job'
import { createBoard, listBoards, renameBoard, setProgress } from './manage'
import { loadBoard, PostgresBoardRepo, requireBoardRole } from './pgRepo'
import { submitOps } from './submitOps'

/**
 * Board routes (Track B, B1.2 and the rest of C-2 `boards` for B1.1):
 *   GET   /projects/:id/boards           → C-2 `Board[]` (viewer and up)
 *   POST  /projects/:id/boards  {name}   → C-2 `Board` (editor and up)
 *   GET   /boards/:id                    → C-2 `BoardWithContent` (viewer and up)
 *   PATCH /boards/:id           {name}   → C-2 `Board` (editor and up)
 *   POST  /boards/:id/ops                → C-2 `SubmitOpsResult` (editor and up; body is an `OpBatch`)
 *   PUT   /boards/:id/progress/:nodeId {status}  private mastery (viewer and up), 204
 * Without a database configured, both answer 503 so a misconfigured deploy is obvious.
 * With a `queue`, every newly applied batch schedules a debounced thumbnail render (B1.7).
 * With a `broadcast`, every newly applied batch goes to the board's live channel (U25, K6), without waiting.
 */
export function registerBoardRoutes(
  app: Hono<AppEnv>,
  auth: ReturnType<typeof requireUser>,
  sql: Sql | null,
  queue: Queue | null = null,
  broadcast: BoardBroadcaster | null = null,
) {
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
    const result = await submitOps(
      {
        repo: new PostgresBoardRepo(db(), user.id),
        userId: user.id,
        // Fire and forget: the broadcaster never throws, and the save must not wait for Realtime.
        onApplied: broadcast ? (batch, version) => void broadcast(id, { batch, version }) : undefined,
      },
      id,
      body,
    )
    if (queue && !result.duplicate) {
      // The batch is saved; a missed thumbnail is not worth failing the request over.
      await scheduleThumbnail(queue, id).catch((e) => console.error(`[${c.get('requestId')}] could not schedule thumbnail for board ${id}`, e))
    }
    return c.json(result)
  })

  const body = async (c: { req: { json(): Promise<unknown> } }) => ((await c.req.json()) ?? {}) as Record<string, unknown>
  app.get('/projects/:id/boards', auth, async (c) => c.json(await listBoards(db(), c.get('user').id, c.req.param('id'))))
  app.post('/projects/:id/boards', auth, async (c) => c.json(await createBoard(db(), c.get('user').id, c.req.param('id'), (await body(c)).name), 201))
  app.patch('/boards/:id', auth, async (c) => c.json(await renameBoard(db(), c.get('user').id, c.req.param('id'), (await body(c)).name)))
  app.put('/boards/:id/progress/:nodeId', auth, async (c) => {
    await setProgress(db(), c.get('user').id, c.req.param('id'), c.req.param('nodeId'), (await body(c)).status)
    return c.body(null, 204)
  })
}
