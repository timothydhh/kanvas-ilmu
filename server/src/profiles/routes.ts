import type { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app'
import type { requireUser } from '../auth'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'
import { AVATAR_TYPES, MAX_AVATAR_BYTES, type AvatarStore } from './avatars'
import { getProfile, setAvatar, updateProfile } from './service'

/**
 * Profiles (U17, C-2 `profiles`, K5):
 *   GET   /profiles/me             → Profile
 *   PATCH /profiles/me   {ProfilePatch} → Profile
 *   PUT   /profiles/me/avatar  raw PNG/JPEG/WebP body (≤ 2 MB) → Profile
 *   GET   /profiles/:userId        → Profile (yourself, or someone you share a project with; 404 otherwise)
 */
const text = (max: number) => z.string().trim().min(1).max(max)
const Patch = z
  .object({
    displayName: text(80).optional(),
    nickname: text(40).nullable().optional(),
    role: z.enum(['student', 'worker', 'other']).nullable().optional(),
    institution: text(120).nullable().optional(),
    company: text(120).nullable().optional(),
  })
  .strict()

export function registerProfileRoutes(app: Hono<AppEnv>, auth: ReturnType<typeof requireUser>, sql: Sql | null, avatars: AvatarStore | null) {
  const db = () => {
    if (!sql) throw new HttpError('offline', 'the database is not configured on this server', undefined, 503)
    return sql
  }

  app.get('/profiles/me', auth, async (c) => c.json(await getProfile(db(), c.get('user').id, c.get('user').id)))

  app.patch('/profiles/me', auth, async (c) => {
    const r = Patch.safeParse(await c.req.json().catch(() => null))
    if (!r.success) {
      const i = r.error.issues[0]
      throw new HttpError('invalid_input', `${i.path.join('.') || 'body'}: ${i.message}`)
    }
    return c.json(await updateProfile(db(), c.get('user').id, r.data))
  })

  app.put('/profiles/me/avatar', auth, async (c) => {
    if (!avatars) throw new HttpError('offline', 'photo upload is not configured on this server', undefined, 503)
    const type = (c.req.header('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!AVATAR_TYPES[type]) throw new HttpError('invalid_input', 'the photo must be PNG, JPEG or WebP', undefined, 415)
    const declared = Number(c.req.header('content-length') ?? 0)
    if (declared > MAX_AVATAR_BYTES) throw new HttpError('invalid_input', 'the photo must be at most 2 MB', undefined, 413)
    const bytes = new Uint8Array(await c.req.arrayBuffer())
    if (bytes.byteLength === 0) throw new HttpError('invalid_input', 'the photo is empty')
    if (bytes.byteLength > MAX_AVATAR_BYTES) throw new HttpError('invalid_input', 'the photo must be at most 2 MB', undefined, 413)
    const me = c.get('user').id
    const url = await avatars.put(me, bytes, type)
    return c.json(await setAvatar(db(), me, url))
  })

  app.get('/profiles/:userId', auth, async (c) => c.json(await getProfile(db(), c.get('user').id, c.req.param('userId'))))
}
