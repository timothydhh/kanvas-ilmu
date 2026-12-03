import type { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app'
import type { requireUser } from '../auth'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'
import type { ObjectStorage } from '../files/storage'
import { signThumbnail } from '../thumbnails/job'
import * as svc from './service'

/**
 * HTTP for workspaces, folders, and projects (B0.6). Mirrors C-2 `KanvasApi.workspaces / folders / projects`:
 *   GET    /workspaces
 *   GET    /workspaces/:id/folders?include=          POST /folders            PATCH /folders/:id
 *   POST   /folders/:id/{archive,trash,restore}
 *   GET    /workspaces/:id/projects?folderId=&pinned=&include=&limit=
 *   GET    /projects/:id    POST /projects    PATCH /projects/:id    POST /projects/:id/{archive,trash,restore}
 */

const name = z.string().trim().min(1, "name can't be empty").max(100, 'name is too long (max 100)')
const id = z.string().uuid()
/** C-2 `CalendarDate`: a real `YYYY-MM-DD` day. */
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use a date like 2026-12-10').refine((d) => {
  const [y, m, day] = d.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, day))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === day
}, 'not a real date')
const include = z.enum(['active', 'archived', 'trashed']).optional()

const CreateFolder = z.object({ workspaceId: id, parentId: id.nullable(), name }).strict()
const UpdateFolder = z.object({ name: name.optional(), parentId: id.nullable().optional(), order: z.number().finite().optional() }).strict()
const CreateProject = z
  .object({ workspaceId: id, folderId: id.nullable(), name, type: z.enum(['study', 'project']), examDate: calendarDate.optional(), deadline: calendarDate.optional() })
  .strict()
const UpdateProject = z
  .object({ name: name.optional(), folderId: id.nullable().optional(), examDate: calendarDate.nullable().optional(), deadline: calendarDate.nullable().optional(), pinned: z.boolean().optional() })
  .strict()
const ProjectQuery = z.object({
  folderId: z.union([id, z.literal('null')]).optional(),
  pinned: z.enum(['true', 'false']).optional(),
  include,
  limit: z.coerce.number().int().min(0).max(500).optional(),
})

/** Parse with Zod; failures become one `invalid_input` with the first problem. */
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value)
  if (!r.success) {
    const i = r.error.issues[0]
    throw new HttpError('invalid_input', `${i.path.join('.') || 'body'}: ${i.message}`)
  }
  return r.data
}

/** `storage` signs `Project.thumbnailUrl` (B1.7); without it, projects are listed without thumbnails. */
export function registerProjectRoutes(app: Hono<AppEnv>, auth: ReturnType<typeof requireUser>, sql: Sql | null, storage: ObjectStorage | null = null) {
  const sign: svc.SignThumbnail = (projectId, path) => signThumbnail(storage, projectId, path)
  const db = () => {
    if (!sql) throw new HttpError('offline', 'the database is not configured on this server', undefined, 503)
    return sql
  }
  const uid = (c: { get(k: 'user'): { id: string } }) => c.get('user').id

  app.get('/workspaces', auth, async (c) => c.json(await svc.listWorkspaces(db(), uid(c))))

  app.get('/workspaces/:id/folders', auth, async (c) => {
    const q = parse(z.object({ include }), c.req.query())
    return c.json(await svc.listFolders(db(), uid(c), c.req.param('id'), q.include))
  })
  app.post('/folders', auth, async (c) => c.json(await svc.createFolder(db(), uid(c), parse(CreateFolder, await c.req.json())), 201))
  app.patch('/folders/:id', auth, async (c) => c.json(await svc.updateFolder(db(), uid(c), c.req.param('id'), parse(UpdateFolder, await c.req.json()))))
  app.post('/folders/:id/archive', auth, async (c) => (await svc.setFolderLifecycle(db(), uid(c), c.req.param('id'), 'archived_at'), c.body(null, 204)))
  app.post('/folders/:id/trash', auth, async (c) => (await svc.setFolderLifecycle(db(), uid(c), c.req.param('id'), 'trashed_at'), c.body(null, 204)))
  app.post('/folders/:id/restore', auth, async (c) => (await svc.restoreFolder(db(), uid(c), c.req.param('id')), c.body(null, 204)))

  app.get('/workspaces/:id/projects', auth, async (c) => {
    const q = parse(ProjectQuery, c.req.query())
    return c.json(
      await svc.listProjects(db(), uid(c), c.req.param('id'), {
        ...(q.folderId !== undefined ? { folderId: q.folderId === 'null' ? null : q.folderId } : {}),
        ...(q.pinned !== undefined ? { pinned: q.pinned === 'true' } : {}),
        ...(q.include ? { include: q.include } : {}),
        ...(q.limit !== undefined ? { limit: q.limit } : {}),
      }, sign),
    )
  })
  app.get('/projects/:id', auth, async (c) => c.json(await svc.getProject(db(), uid(c), c.req.param('id'), sign)))
  app.post('/projects', auth, async (c) => c.json(await svc.createProject(db(), uid(c), parse(CreateProject, await c.req.json())), 201))
  app.patch('/projects/:id', auth, async (c) => c.json(await svc.updateProject(db(), uid(c), c.req.param('id'), parse(UpdateProject, await c.req.json()), sign)))
  for (const action of ['archive', 'trash', 'restore'] as const) {
    app.post(`/projects/:id/${action}`, auth, async (c) => (await svc.setProjectLifecycle(db(), uid(c), c.req.param('id'), action), c.body(null, 204)))
  }
}
