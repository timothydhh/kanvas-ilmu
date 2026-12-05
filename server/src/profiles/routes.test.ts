import { beforeAll, describe, expect, it } from 'vitest'
import type { InviteLink, Profile, Project, Workspace } from '../../../src/shared/api'
import { createApp } from '../app'
import type { VerifyToken } from '../auth'
import { loadConfig } from '../config'
import { createTestDb, type TestDb } from '../db/testDb'
import { HttpError } from '../errors'
import { memoryAvatars } from './avatars'

/** Profiles over HTTP on PGlite with every migration (U17). */

const ANA = '00000000-0000-0000-0000-0000000001a1'
const BO = '00000000-0000-0000-0000-0000000001b1'
const STRANGER = '00000000-0000-0000-0000-0000000001c1'
const USERS = [ANA, BO, STRANGER]

let t: TestDb
const avatars = memoryAvatars()
const verifyToken: VerifyToken = async (token) => {
  if (!USERS.includes(token)) throw new HttpError('unauthorized', 'invalid access token')
  return { id: token, email: null, token }
}
const app = () => createApp(loadConfig({ NODE_ENV: 'test', APP_ORIGIN: 'https://app.knot.test' }), { verifyToken, sql: t.sql, avatars })

async function call<T = unknown>(user: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const raw = body instanceof Uint8Array
  const res = await app().request(path, {
    method,
    headers: { Authorization: `Bearer ${user}`, ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: raw ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) } : {}),
  })
  return { status: res.status, body: (await res.json()) as T }
}

beforeAll(async () => {
  t = await createTestDb()
  await t.addUser(ANA, 'ana@x.co')
  await t.addUser(BO, 'bo@x.co')
  await t.addUser(STRANGER, 'stranger@x.co')
  // Ana and Bo share a project; the stranger shares nothing.
  const ws = (await call<Workspace[]>(ANA, 'GET', '/workspaces')).body[0].id
  const p = (await call<Project>(ANA, 'POST', '/projects', { workspaceId: ws, folderId: null, name: 'Bio', type: 'study' })).body.id
  const link = (await call<InviteLink>(ANA, 'POST', `/projects/${p}/invite-links`, { role: 'viewer' })).body
  await call(BO, 'POST', '/invites/accept', { token: link.url.split('/invite/')[1] })
})

describe('profiles (U17)', () => {
  it('reads and updates your own profile; null clears a field', async () => {
    expect((await call<Profile>(ANA, 'GET', '/profiles/me')).body).toMatchObject({ userId: ANA })
    const updated = await call<Profile>(ANA, 'PATCH', '/profiles/me', { displayName: 'Ana P', nickname: 'ana', role: 'student', institution: 'BINUS University' })
    expect(updated.body).toEqual({ userId: ANA, displayName: 'Ana P', nickname: 'ana', role: 'student', institution: 'BINUS University' })
    expect((await call<Profile>(ANA, 'PATCH', '/profiles/me', { nickname: null })).body.nickname).toBeUndefined()
    expect((await call<Profile>(ANA, 'GET', '/profiles/me')).body.displayName).toBe('Ana P')
  })

  it('rejects bad input and unknown keys', async () => {
    expect((await call(ANA, 'PATCH', '/profiles/me', { role: 'king' })).status).toBe(400)
    expect((await call(ANA, 'PATCH', '/profiles/me', { email: 'evil@x.co' })).status).toBe(400)
    expect((await call(ANA, 'PATCH', '/profiles/me', { displayName: '' })).status).toBe(400)
    expect((await call(ANA, 'PATCH', '/profiles/me', { nickname: 'x'.repeat(41) })).status).toBe(400)
  })

  it("shows a profile to people who share a project, and to nobody else", async () => {
    expect((await call<Profile>(BO, 'GET', `/profiles/${ANA}`)).body.displayName).toBe('Ana P')
    expect((await call(STRANGER, 'GET', `/profiles/${ANA}`)).status).toBe(404)
    expect((await call(ANA, 'GET', '/profiles/not-a-uuid')).status).toBe(404)
  })

  it('uploads a photo of an allowed type and size', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const ok = await call<Profile>(ANA, 'PUT', '/profiles/me/avatar', png, { 'Content-Type': 'image/png' })
    expect(ok.status).toBe(200)
    expect(ok.body.avatarUrl).toMatch(new RegExp(`^memory://avatars/${ANA}/[0-9a-f-]+\\.png$`))
    expect(avatars.objects.get(ok.body.avatarUrl!)).toEqual(png)
    expect((await call(ANA, 'PUT', '/profiles/me/avatar', png, { 'Content-Type': 'image/gif' })).status).toBe(415)
    expect((await call(ANA, 'PUT', '/profiles/me/avatar', new Uint8Array(2 * 1024 * 1024 + 1), { 'Content-Type': 'image/png' })).status).toBe(413)
  })
})

describe('profile rows in the database (U17)', () => {
  it('takes the name and photo from Google sign-up metadata', async () => {
    const id = '00000000-0000-0000-0000-0000000001d1'
    await t.sql.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'g@x.co', '{"full_name":"Gita G","picture":"https://lh3.googleusercontent.com/a/x"}')`, [id])
    const { rows } = await t.sql.query<{ name: string; avatar_url: string }>(`select name, avatar_url from profiles where id = $1`, [id])
    expect(rows[0]).toEqual({ name: 'Gita G', avatar_url: 'https://lh3.googleusercontent.com/a/x' })
  })
})
