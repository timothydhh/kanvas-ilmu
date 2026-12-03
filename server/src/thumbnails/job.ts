/**
 * Project thumbnails after saves (Track B, B1.7).
 *
 * A successful `POST /boards/:id/ops` calls `scheduleThumbnail`: one insert into the job queue
 * (B1.4), delayed by a few seconds and deduped per board, so a burst of edits becomes one render
 * and the save never waits for rendering or Storage. The worker then runs `renderProjectThumbnail`:
 * render the board (render.ts), upload it to private Storage under a versioned key, point
 * `projects.thumbnail_path` at it, and delete the previous object. Project listings turn the path
 * into a short-lived signed URL, so the dashboard needs no board fetch per card.
 *
 * Only the project's first board ("Main") makes its thumbnail, so the card doesn't flip between
 * boards. The job is idempotent: re-running it at the same board version does nothing.
 */
import type { Sql } from '../db/sql'
import { StorageError, type ObjectStorage } from '../files/storage'
import type { Queue } from '../queue/queue'
import type { BoardSnapshot } from '../../../src/shared/types'
import { renderThumbnailSvg } from './render'

export const THUMBNAIL_JOB = 'thumbnail.render'
/** How long after the last save the render waits. Saves inside this window share one job. */
export const THUMBNAIL_DEBOUNCE_MS = 10_000
/** Signed thumbnail URLs stay valid this long (same as file URLs); the dashboard refetches projects well within it. */
export const THUMBNAIL_URL_SEC = 3600
/** Re-renders if the board moved while rendering, at most this many times per job. */
const MAX_PASSES = 3

export interface ThumbnailDeps {
  sql: Sql
  storage: ObjectStorage
}

export const thumbnailPath = (projectId: string, boardId: string, version: number) => `thumbnails/${projectId}/${boardId}-v${version}.svg`

/**
 * Whether `path` is one of this project's own thumbnails. Thumbnails share the bucket with uploads,
 * so the server only ever signs or deletes a stored `thumbnail_path` that passes this check, even
 * though clients can no longer write the column (review on #103).
 */
export const isOwnThumbnail = (projectId: string, path: string) =>
  path.startsWith(`thumbnails/${projectId}/`) && !path.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')

/** Queue a render for this board, `delayMs` from now. Returns the job id (an existing one if a render is already pending). */
export function scheduleThumbnail(queue: Queue, boardId: string, delayMs = THUMBNAIL_DEBOUNCE_MS): Promise<string> {
  return queue.enqueue({ kind: THUMBNAIL_JOB, payload: { boardId }, dedupeKey: boardId, runAt: new Date(Date.now() + delayMs), maxAttempts: 3 })
}

export function registerThumbnailJob(queue: Queue, deps: ThumbnailDeps): void {
  queue.handle(THUMBNAIL_JOB, async (job) => {
    const { boardId } = (job.payload ?? {}) as { boardId?: unknown }
    if (typeof boardId === 'string') await renderProjectThumbnail(deps, boardId)
  })
}

type Row = { project_id: string; version: number; snapshot: BoardSnapshot; thumbnail_path: string | null; is_first: boolean }

/** Render the board's thumbnail if it is its project's first board and the stored one is out of date. */
export async function renderProjectThumbnail({ sql, storage }: ThumbnailDeps, boardId: string): Promise<void> {
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const { rows } = await sql.query<Row>(
      `select b.project_id, b.version, b.snapshot, p.thumbnail_path,
              b.id = (select f.id from boards f where f.project_id = b.project_id order by f.created_at, f.id limit 1) as is_first
         from boards b join projects p on p.id = b.project_id
        where b.id = $1`,
      [boardId],
    )
    const b = rows[0]
    if (!b || !b.is_first) return
    const path = thumbnailPath(b.project_id, boardId, b.version)
    if (b.thumbnail_path === path) return

    const svg = new TextEncoder().encode(renderThumbnailSvg(b.snapshot))
    try {
      await storage.put(path, svg, 'image/svg+xml')
    } catch (e) {
      // Already uploaded by an earlier attempt that crashed before the update below (same version,
      // same content). Supabase has answered a duplicate with 400 or 409 over time, so on any other
      // error replace our own versioned key once; a real outage fails again and the queue retries.
      if (!(e instanceof StorageError)) throw e
      if (e.status !== 409) {
        await storage.remove(path)
        await storage.put(path, svg, 'image/svg+xml')
      }
    }
    // Only move forward: an older render never replaces a newer one.
    const updated = await sql.query(
      `update projects set thumbnail_path = $2
        where id = $1 and thumbnail_path is distinct from $2
          and (select version from boards where id = $3) = $4
        returning id`,
      [b.project_id, path, boardId, b.version],
    )
    if (updated.rows.length && b.thumbnail_path && isOwnThumbnail(b.project_id, b.thumbnail_path)) {
      await storage.remove(b.thumbnail_path).catch((e) => console.error('[thumbnail] could not delete', b.thumbnail_path, e))
    }
    if (!updated.rows.length) {
      // The board moved on while we rendered: our object is stale, render the new version.
      await storage.remove(path).catch(() => {})
      continue
    }
    // Saved again after our read? Then render that too (a save during this job joined it, see the dedupe key).
    const now = await sql.query<{ version: number }>(`select version from boards where id = $1`, [boardId])
    if (now.rows[0]?.version === b.version) return
  }
}

/**
 * C-2 `Project.thumbnailUrl` for a stored path: a signed URL, or nothing when there is no thumbnail,
 * no storage, the path is not this project's own thumbnail, or signing fails (the dashboard then
 * draws its own fallback).
 */
export async function signThumbnail(storage: ObjectStorage | null, projectId: string, path: string | null): Promise<string | undefined> {
  if (!storage || !path) return undefined
  if (!isOwnThumbnail(projectId, path)) {
    console.error('[thumbnail] refusing to sign a path outside the project', projectId, path)
    return undefined
  }
  try {
    return await storage.signedUrl(path, THUMBNAIL_URL_SEC)
  } catch (e) {
    console.error('[thumbnail] could not sign', path, e)
    return undefined
  }
}
