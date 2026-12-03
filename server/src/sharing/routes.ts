import type { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app'
import type { requireUser } from '../auth'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'
import * as svc from './service'

/**
 * HTTP for C-2 `sharing` (B0.7):
 *   GET    /projects/:id/members                      listMembers
 *   POST   /projects/:id/invites        {email, role} invite
 *   POST   /projects/:id/invite-links   {role}        createInviteLink
 *   PATCH  /projects/:id/members/:uid   {role}        updateRole
 *   DELETE /projects/:id/members/:uid                 removeMember (yourself = leave)
 *   POST   /invites/accept              {token}       acceptInvite
 *   POST   /me/claim-invites                          after sign-in: join projects with pending email invites
 */

const role = z.enum(['editor', 'commenter', 'viewer'], { message: 'pick viewer, commenter, or editor' })
const Invite = z.object({ email: z.string().trim().email('enter a valid email address').max(254), role }).strict()
const LinkBody = z.object({ role }).strict()
const RoleBody = z.object({ role }).strict()
const Accept = z.object({ token: z.string().min(16).max(200) }).strict()

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value)
  if (!r.success) {
    const i = r.error.issues[0]
    throw new HttpError('invalid_input', `${i.path.join('.') || 'body'}: ${i.message}`)
  }
  return r.data
}

export function registerSharingRoutes(app: Hono<AppEnv>, auth: ReturnType<typeof requireUser>, sql: Sql | null, appOrigin: string) {
  const db = () => {
    if (!sql) throw new HttpError('offline', 'the database is not configured on this server', undefined, 503)
    return sql
  }
  const uid = (c: { get(k: 'user'): { id: string } }) => c.get('user').id

  app.get('/projects/:id/members', auth, async (c) => c.json(await svc.listMembers(db(), uid(c), c.req.param('id'))))
  app.post('/projects/:id/invites', auth, async (c) => {
    const b = parse(Invite, await c.req.json())
    return c.json(await svc.invite(db(), uid(c), c.req.param('id'), b.email, b.role), 201)
  })
  app.post('/projects/:id/invite-links', auth, async (c) => {
    const b = parse(LinkBody, await c.req.json())
    return c.json(await svc.createInviteLink(db(), uid(c), c.req.param('id'), b.role, appOrigin), 201)
  })
  app.patch('/projects/:id/members/:uid', auth, async (c) => {
    const b = parse(RoleBody, await c.req.json())
    return c.json(await svc.updateRole(db(), uid(c), c.req.param('id'), c.req.param('uid'), b.role))
  })
  app.delete('/projects/:id/members/:uid', auth, async (c) => {
    await svc.removeMember(db(), uid(c), c.req.param('id'), c.req.param('uid'))
    return c.body(null, 204)
  })
  app.post('/invites/accept', auth, async (c) => c.json(await svc.acceptInvite(db(), uid(c), parse(Accept, await c.req.json()).token)))
  app.post('/me/claim-invites', auth, async (c) => c.json({ projectIds: await svc.claimEmailInvites(db(), uid(c)) }))
}
