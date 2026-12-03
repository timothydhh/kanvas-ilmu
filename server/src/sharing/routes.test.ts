import { beforeAll, describe, expect, it } from 'vitest'
import type { InviteLink, Member, Project, Workspace } from '../../../src/shared/api'
import { createApp } from '../app'
import type { VerifyToken } from '../auth'
import { loadConfig } from '../config'
import { HttpError } from '../errors'
import { createTestDb, type TestDb } from '../db/testDb'

/** Sharing over HTTP on PGlite with the real migration. */

const ANA = '00000000-0000-0000-0000-0000000000a1' // owner
const BO = '00000000-0000-0000-0000-0000000000b1'
const CY = '00000000-0000-0000-0000-0000000000c1'
const DEE = '00000000-0000-0000-0000-0000000000d1'
const USERS = [ANA, BO, CY, DEE]

let t: TestDb
let projectId: string

const verifyToken: VerifyToken = async (token) => {
  if (!USERS.includes(token)) throw new HttpError('unauthorized', 'invalid access token')
  return { id: token, email: null, token }
}
const app = () => createApp(loadConfig({ NODE_ENV: 'test', APP_ORIGIN: 'https://app.kanvas.test' }), { verifyToken, sql: t.sql })

async function call<T = unknown>(user: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await app().request(path, {
    method,
    headers: { Authorization: `Bearer ${user}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, body: res.status === 204 ? (null as T) : ((await res.json()) as T) }
}
const members = async (user = ANA) => (await call<Member[]>(user, 'GET', `/projects/${projectId}/members`)).body
const tokenOf = (link: InviteLink) => link.url.split('/invite/')[1]

beforeAll(async () => {
  t = await createTestDb()
  await t.addUser(ANA, 'ana@x.co')
  await t.addUser(BO, 'bo@x.co')
  await t.addUser(CY, 'cy@x.co')
  await t.addUser(DEE, 'dee@x.co')
  const ws = (await call<Workspace[]>(ANA, 'GET', '/workspaces')).body[0].id
  projectId = (await call<Project>(ANA, 'POST', '/projects', { workspaceId: ws, folderId: null, name: 'NLP', type: 'study' })).body.id
})

describe('review fixes (#54)', () => {
  it('removing or demoting a member sticks: open links are revoked and existing roles never change on accept', async () => {
    const ws = (await call<Workspace[]>(ANA, 'GET', '/workspaces')).body[0].id
    const p = (await call<Project>(ANA, 'POST', '/projects', { workspaceId: ws, folderId: null, name: 'Fix', type: 'study' })).body.id
    const link = (await call<InviteLink>(ANA, 'POST', `/projects/${p}/invite-links`, { role: 'editor' })).body
    expect((await call<Project>(BO, 'POST', '/invites/accept', { token: tokenOf(link) })).body.role).toBe('editor')
    await call(ANA, 'PATCH', `/projects/${p}/members/${BO}`, { role: 'viewer' })
    expect((await call(BO, 'POST', '/invites/accept', { token: tokenOf(link) })).status).toBe(404) // link revoked
    const link2 = (await call<InviteLink>(ANA, 'POST', `/projects/${p}/invite-links`, { role: 'editor' })).body
    expect((await call<Project>(BO, 'POST', '/invites/accept', { token: tokenOf(link2) })).body.role).toBe('viewer') // role kept
    await call(ANA, 'DELETE', `/projects/${p}/members/${BO}`)
    expect((await call(BO, 'POST', '/invites/accept', { token: tokenOf(link2) })).status).toBe(404)
    expect((await call(BO, 'GET', `/projects/${p}`)).status).toBe(404)
  })

  it('concurrent invites to one address make one invite; unverified users cannot accept email invites (review on #54)', async () => {
    const ws = (await call<Workspace[]>(ANA, 'GET', '/workspaces')).body[0].id
    const p = (await call<Project>(ANA, 'POST', '/projects', { workspaceId: ws, folderId: null, name: 'Race', type: 'study' })).body.id
    const results = await Promise.all([1, 2, 3].map(() => call(ANA, 'POST', `/projects/${p}/invites`, { email: 'race@x.co', role: 'viewer' })))
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409])
    expect(results.find((r) => r.status === 409)?.body).toMatchObject({ code: 'conflict', retryable: false }) // retrying can't help
    expect((await t.sql.query(`select 1 from invites where project_id = $1 and email = 'race@x.co'`, [p])).rows.length).toBe(1)

    const EVE = '00000000-0000-0000-0000-0000000000e1'
    await t.addUser(EVE, 'eve@x.co')
    USERS.push(EVE)
    const token = 'unverified-token-0123456789'
    await t.sql.query(
      `insert into invites (project_id, email, role, token_hash, created_by) values ($1, 'eve@x.co', 'editor', public.invite_token_hash($2), $3)`,
      [p, token, ANA],
    )
    await t.sql.query(`update auth.users set email_confirmed_at = null where id = $1`, [EVE])
    expect((await call(EVE, 'POST', '/invites/accept', { token })).status).toBe(403)
    await t.sql.query(`update auth.users set email_confirmed_at = now() where id = $1`, [EVE])
    expect((await call(EVE, 'POST', '/invites/accept', { token })).status).toBe(200)
  })

  it('a malformed pending id is 404, not 500', async () => {
    const ws = (await call<Workspace[]>(ANA, 'GET', '/workspaces')).body[0].id
    const p = (await call<Project>(ANA, 'POST', '/projects', { workspaceId: ws, folderId: null, name: 'Ids', type: 'study' })).body.id
    expect((await call(ANA, 'DELETE', `/projects/${p}/members/invite_${'a'.repeat(36)}`)).status).toBe(404)
  })
})

describe('sharing', () => {
  it('owner invites by email: shown as pending, duplicates rejected, only owners may invite', async () => {
    const r = await call<Member>(ANA, 'POST', `/projects/${projectId}/invites`, { email: ' Bo@X.co ', role: 'editor' })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ email: 'bo@x.co', role: 'editor', pending: true })
    expect(r.body.userId).toMatch(/^invite_/)
    expect((await members()).map((m) => [m.email, m.role, m.pending])).toEqual([['ana@x.co', 'owner', false], ['bo@x.co', 'editor', true]])
    expect((await call(ANA, 'POST', `/projects/${projectId}/invites`, { email: 'bo@x.co', role: 'viewer' })).status).toBe(409)
    expect((await call(ANA, 'POST', `/projects/${projectId}/invites`, { email: 'not-an-email', role: 'viewer' })).status).toBe(400)
    expect((await call(ANA, 'POST', `/projects/${projectId}/invites`, { email: 'x@x.co', role: 'owner' })).status).toBe(400)
    expect((await call(CY, 'POST', `/projects/${projectId}/invites`, { email: 'z@x.co', role: 'viewer' })).status).toBe(404)
  })

  it('a pending email invite is claimed on sign-in by the verified address', async () => {
    const r = await call<{ projectIds: string[] }>(BO, 'POST', '/me/claim-invites')
    expect(r.body.projectIds).toEqual([projectId])
    expect((await members()).find((m) => m.email === 'bo@x.co')).toMatchObject({ userId: BO, role: 'editor', pending: false })
    expect((await call<{ projectIds: string[] }>(BO, 'POST', '/me/claim-invites')).body.projectIds).toEqual([])
  })

  it('invite links: on the app origin, expire in 7 days, join with that role', async () => {
    const r = await call<InviteLink>(ANA, 'POST', `/projects/${projectId}/invite-links`, { role: 'viewer' })
    expect(r.status).toBe(201)
    expect(r.body.url).toMatch(/^https:\/\/app\.kanvas\.test\/invite\/[A-Za-z0-9_-]{30,}$/)
    expect(Date.parse(r.body.expiresAt!) - Date.now()).toBeGreaterThan(6.9 * 86400e3)
    const joined = await call<Project>(CY, 'POST', '/invites/accept', { token: tokenOf(r.body) })
    expect(joined.status).toBe(200)
    expect(joined.body).toMatchObject({ id: projectId, role: 'viewer' })
    expect((await call(DEE, 'POST', '/invites/accept', { token: 'x'.repeat(32) })).status).toBe(404)
    expect((await call(BO, 'POST', `/projects/${projectId}/invite-links`, { role: 'viewer' })).status).toBe(403)
  })

  it('an email invite can only be accepted by that address', async () => {
    // An email invite's token only travels in the invitation email, so make one from a link
    // and address it to zed, the way the email would carry it.
    const link = await call<InviteLink>(ANA, 'POST', `/projects/${projectId}/invite-links`, { role: 'editor' })
    await t.sql.query(`update invites set email = 'zed@x.co' where token_hash = public.invite_token_hash($1)`, [tokenOf(link.body)])
    expect((await call(DEE, 'POST', '/invites/accept', { token: tokenOf(link.body) })).status).toBe(403)
  })

  it('owner changes roles and cancels invites; members see the list but cannot manage it', async () => {
    expect((await call<Member>(ANA, 'PATCH', `/projects/${projectId}/members/${CY}`, { role: 'commenter' })).body).toMatchObject({ userId: CY, role: 'commenter' })
    expect((await call(ANA, 'PATCH', `/projects/${projectId}/members/${ANA}`, { role: 'viewer' })).status).toBe(400)
    expect((await call(BO, 'PATCH', `/projects/${projectId}/members/${CY}`, { role: 'editor' })).status).toBe(403)
    const pending = (await members()).find((m) => m.email === 'zed@x.co')!
    expect((await call<Member>(ANA, 'PATCH', `/projects/${projectId}/members/${pending.userId}`, { role: 'viewer' })).body.role).toBe('viewer')
    expect((await call(BO, 'DELETE', `/projects/${projectId}/members/${pending.userId}`)).status).toBe(403)
    expect((await call(ANA, 'DELETE', `/projects/${projectId}/members/${pending.userId}`)).status).toBe(204)
    expect((await members(CY)).map((m) => m.email)).not.toContain('zed@x.co')
    expect((await call(DEE, 'GET', `/projects/${projectId}/members`)).status).toBe(404)
  })

  it('members can leave, can\'t remove others, and nobody removes the owner', async () => {
    expect((await call(BO, 'DELETE', `/projects/${projectId}/members/${CY}`)).status).toBe(403)
    expect((await call(ANA, 'DELETE', `/projects/${projectId}/members/${ANA}`)).status).toBe(400)
    expect((await call(CY, 'DELETE', `/projects/${projectId}/members/${CY}`)).status).toBe(204)
    expect((await call(CY, 'GET', `/projects/${projectId}`)).status).toBe(404)
    expect((await call(ANA, 'DELETE', `/projects/${projectId}/members/${BO}`)).status).toBe(204)
    expect((await members()).map((m) => m.userId)).toEqual([ANA])
  })
})
