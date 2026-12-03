import { beforeAll, describe, expect, it } from 'vitest'
import type { Folder, Project, Workspace } from '../../../src/shared/api'
import { createApp } from '../app'
import type { VerifyToken } from '../auth'
import { loadConfig } from '../config'
import { HttpError } from '../errors'
import { createTestDb, type TestDb } from '../db/testDb'

/** Workspaces, folders, projects over HTTP on PGlite with the real migration. Same rules as the mock (#24). */

const ANA = '00000000-0000-0000-0000-0000000000a1'
const BO = '00000000-0000-0000-0000-0000000000b1'
const CY = '00000000-0000-0000-0000-0000000000c1'

let t: TestDb
let anaWs: string

const verifyToken: VerifyToken = async (token) => {
  if (![ANA, BO, CY].includes(token)) throw new HttpError('unauthorized', 'invalid access token')
  return { id: token, email: null, token }
}
const app = () => createApp(loadConfig({ NODE_ENV: 'test' }), { verifyToken, sql: t.sql })

async function call<T = unknown>(user: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await app().request(path, {
    method,
    headers: { Authorization: `Bearer ${user}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, body: res.status === 204 ? (null as T) : ((await res.json()) as T) }
}

const project = async (user: string, input: Record<string, unknown>) => (await call<Project>(user, 'POST', '/projects', { workspaceId: anaWs, folderId: null, type: 'study', ...input })).body
const folder = async (name: string, parentId: string | null = null) => (await call<Folder>(ANA, 'POST', '/folders', { workspaceId: anaWs, parentId, name })).body
const projects = async (user: string, query = '') => (await call<Project[]>(user, 'GET', `/workspaces/${anaWs}/projects${query}`)).body
const share = (projectId: string, userId: string, role: string) => t.sql.query(`insert into project_members (project_id, user_id, role) values ($1, $2, $3)`, [projectId, userId, role])

beforeAll(async () => {
  t = await createTestDb()
  await t.addUser(ANA, 'ana@x.co')
  await t.addUser(BO, 'bo@x.co')
  await t.addUser(CY, 'cy@x.co')
  anaWs = (await call<Workspace[]>(ANA, 'GET', '/workspaces')).body[0].id
})

describe('workspaces', () => {
  it('lists your personal workspace, and others only through a shared project', async () => {
    expect((await call<Workspace[]>(ANA, 'GET', '/workspaces')).body).toEqual([{ id: anaWs, name: 'Personal', role: 'owner' }])
    const p = await project(ANA, { name: 'Shared with Bo' })
    await share(p.id, BO, 'editor')
    const bo = (await call<Workspace[]>(BO, 'GET', '/workspaces')).body
    expect(bo.map((w) => w.role).sort()).toEqual(['editor', 'owner'])
    expect(bo.find((w) => w.id === anaWs)).toEqual({ id: anaWs, name: 'Personal', role: 'editor' })
    // Bo sees Ana's workspace but not her folders; Cy doesn't see it at all.
    expect((await call(BO, 'GET', `/workspaces/${anaWs}/folders`)).body).toEqual([])
    expect((await call(CY, 'GET', `/workspaces/${anaWs}/folders`)).status).toBe(404)
  })
})

describe('projects', () => {
  it('creates a project you own, with a Main board, calendar dates as-is, and per-caller fields', async () => {
    const p = await project(ANA, { name: '  NLP  ', examDate: '2026-12-10' })
    expect(p).toMatchObject({ name: 'NLP', type: 'study', examDate: '2026-12-10', role: 'owner', pinned: false, progress: 0, folderId: null })
    expect(p.members).toEqual([{ userId: ANA, name: 'ana' }])
    const boards = await t.sql.query<{ name: string }>(`select name from boards where project_id = $1`, [p.id])
    expect(boards.rows).toEqual([{ name: 'Main' }])
  })

  it('validates input', async () => {
    for (const bad of [{ name: '' }, { name: 'x'.repeat(101) }, { name: 'ok', type: 'nope' }, { name: 'ok', examDate: '2026-02-31' }, { name: 'ok', examDate: '2026-12-09T17:00:00Z' }, { name: 'ok', extra: 1 }]) {
      const r = await call(ANA, 'POST', '/projects', { workspaceId: anaWs, folderId: null, type: 'study', ...bad })
      expect(r.status, JSON.stringify(bad)).toBe(400)
    }
    expect((await call(CY, 'POST', '/projects', { workspaceId: anaWs, folderId: null, type: 'study', name: 'intruder' })).status).toBe(404)
  })

  it('progress counts the caller\'s own mastered concepts', async () => {
    const p = await project(ANA, { name: 'Progress' })
    const board = (await t.sql.query<{ id: string }>(`select id from boards where project_id = $1`, [p.id])).rows[0].id
    const nodes = ['a', 'b', 'c', 'd'].map((id) => ({ id, clusterId: null, kind: 'concept', title: id, x: 0, y: 0 })).concat([{ id: 'n', clusterId: null, kind: 'note', title: 'n', x: 0, y: 0 }])
    await t.sql.query(`update boards set snapshot = $2::jsonb where id = $1`, [board, JSON.stringify({ clusters: [], nodes, edges: [] })])
    await share(p.id, BO, 'viewer')
    await t.sql.query(`insert into user_node_progress (user_id, board_id, node_id, status) values ($1, $3, 'a', 'mastered'), ($1, $3, 'b', 'learning'), ($2, $3, 'a', 'mastered'), ($2, $3, 'c', 'mastered'), ($2, $3, 'd', 'mastered')`, [ANA, BO, board])
    expect((await call<Project>(ANA, 'GET', `/projects/${p.id}`)).body.progress).toBe(0.25)
    expect((await call<Project>(BO, 'GET', `/projects/${p.id}`)).body.progress).toBe(0.75)
  })

  it('editors change details, viewers only pin (pins are personal), and null clears a date', async () => {
    const p = await project(ANA, { name: 'Roles', examDate: '2026-12-10' })
    await share(p.id, BO, 'editor')
    await share(p.id, CY, 'viewer')
    expect((await call<Project>(BO, 'PATCH', `/projects/${p.id}`, { name: 'Renamed', examDate: null })).body).toMatchObject({ name: 'Renamed' })
    expect((await call<Project>(ANA, 'GET', `/projects/${p.id}`)).body.examDate).toBeUndefined()
    expect((await call(CY, 'PATCH', `/projects/${p.id}`, { name: 'nope' })).status).toBe(403)
    expect((await call<Project>(CY, 'PATCH', `/projects/${p.id}`, { pinned: true })).body.pinned).toBe(true)
    expect((await call<Project>(ANA, 'GET', `/projects/${p.id}`)).body.pinned).toBe(false)
  })

  it('only the owner archives, trashes, or restores; lists filter by lifecycle', async () => {
    const p = await project(ANA, { name: 'Lifecycle' })
    await share(p.id, BO, 'editor')
    expect((await call(BO, 'POST', `/projects/${p.id}/archive`)).status).toBe(403)
    expect((await call(ANA, 'POST', `/projects/${p.id}/archive`)).status).toBe(204)
    expect((await projects(ANA)).some((x) => x.id === p.id)).toBe(false)
    expect((await projects(ANA, '?include=archived')).map((x) => x.id)).toContain(p.id)
    await call(ANA, 'POST', `/projects/${p.id}/trash`)
    expect((await projects(ANA, '?include=archived')).map((x) => x.id)).not.toContain(p.id)
    expect((await projects(ANA, '?include=trashed')).map((x) => x.id)).toContain(p.id)
    await call(ANA, 'POST', `/projects/${p.id}/restore`)
    expect((await call<Project>(ANA, 'GET', `/projects/${p.id}`)).body).not.toHaveProperty('trashedAt')
  })

  it('pinned filters before limit, and board edits bump updatedAt and the order (review on #53)', async () => {
    const old = await project(ANA, { name: 'Old pinned' })
    await call(ANA, 'PATCH', `/projects/${old.id}`, { pinned: true })
    for (const n of [1, 2, 3]) await project(ANA, { name: `Newer ${n}` })
    const pinned = await projects(ANA, '?pinned=true&limit=1')
    expect(pinned.map((p) => p.name)).toEqual(['Old pinned'])

    await new Promise((r) => setTimeout(r, 5))
    await t.sql.query(`update boards set updated_at = now() where project_id = $1`, [old.id])
    const latest = (await projects(ANA, '?limit=1'))[0]
    expect(latest.id).toBe(old.id)
    expect(Date.parse(latest.updatedAt)).toBeGreaterThan(Date.parse(old.updatedAt))
  })

  it('hides projects from non-members and supports folder, pinned, and limit filters', async () => {
    const p = await project(ANA, { name: 'Private' })
    expect((await call(CY, 'GET', `/projects/${p.id}`)).status).toBe(404)
    expect((await call(CY, 'GET', `/projects/not-a-uuid`)).status).toBe(404)
    expect((await projects(CY)).map((x) => x.id)).not.toContain(p.id)
    const f = await folder('Filters')
    await call(ANA, 'PATCH', `/projects/${p.id}`, { folderId: f.id, pinned: true })
    expect((await projects(ANA, `?folderId=${f.id}`)).map((x) => x.id)).toEqual([p.id])
    expect((await projects(ANA, '?pinned=true')).map((x) => x.id)).toContain(p.id)
    expect(await projects(ANA, '?limit=1')).toHaveLength(1)
  })
})

describe('folders', () => {
  it('creates nested folders in order and rejects moving a folder into itself', async () => {
    const a = await folder('A')
    const b = await folder('B')
    expect(b.order).toBe(a.order + 1)
    const a1 = await folder('A1', a.id)
    expect((await call(ANA, 'PATCH', `/folders/${a.id}`, { parentId: a1.id })).status).toBe(400)
    expect((await call<Folder>(ANA, 'PATCH', `/folders/${b.id}`, { parentId: a.id, order: 5, name: 'B2' })).body).toMatchObject({ parentId: a.id, order: 5, name: 'B2' })
    expect((await call(BO, 'POST', '/folders', { workspaceId: anaWs, parentId: null, name: 'x' })).status).toBe(404)
  })

  it("a workspace editor can't archive, trash, or restore a folder holding someone else's project (review on #53)", async () => {
    await t.sql.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor') on conflict do nothing`, [anaWs, BO])
    const f = await folder('Shared course')
    const anas = await project(ANA, { name: "Ana's", folderId: f.id })
    for (const action of ['archive', 'trash', 'restore']) {
      const res = await call<{ code: string }>(BO, 'POST', `/folders/${f.id}/${action}`)
      expect([action, res.status, res.body.code]).toEqual([action, 403, 'forbidden'])
    }
    expect((await call<Project>(ANA, 'GET', `/projects/${anas.id}`)).body).not.toHaveProperty('archivedAt')
    expect((await call<Folder[]>(ANA, 'GET', `/workspaces/${anaWs}/folders`)).body.map((x) => x.id)).toContain(f.id) // still active
    expect((await call(ANA, 'POST', `/folders/${f.id}/archive`)).status).toBe(204) // the owner still can
  })

  it('racing moves cannot make two folders each other\'s parent (review on #53)', async () => {
    const a = await folder('Race A')
    const b = await folder('Race B')
    const [r1, r2] = await Promise.all([
      call(ANA, 'PATCH', `/folders/${a.id}`, { parentId: b.id }),
      call(ANA, 'PATCH', `/folders/${b.id}`, { parentId: a.id }),
    ])
    expect([r1.status, r2.status].sort()).toEqual([200, 400])
    // And straight at the database, past the service's own check:
    await expect(t.sql.query(`update folders set parent_id = $2 where id = $1`, [a.id, a.id])).rejects.toThrow(/folder_cycle/)
  })

  it('archive cascades to sub-folders and their projects; restore undoes exactly that set', async () => {
    const top = await folder('Course')
    const sub = await folder('Week 1', top.id)
    const inTop = await project(ANA, { name: 'In top', folderId: top.id })
    const inSub = await project(ANA, { name: 'In sub', folderId: sub.id })
    const alreadyArchived = await project(ANA, { name: 'Archived earlier', folderId: sub.id })
    await call(ANA, 'POST', `/projects/${alreadyArchived.id}/archive`)
    // Restore matches items by the folder's archive timestamp. PGlite's clock has millisecond
    // resolution (Postgres: microseconds), so keep the two archives in different milliseconds.
    await new Promise((r) => setTimeout(r, 5))

    expect((await call(ANA, 'POST', `/folders/${top.id}/archive`)).status).toBe(204)
    const archivedFolders = (await call<Folder[]>(ANA, 'GET', `/workspaces/${anaWs}/folders?include=archived`)).body.map((f) => f.id)
    expect(archivedFolders).toEqual(expect.arrayContaining([top.id, sub.id]))
    const archivedProjects = (await projects(ANA, '?include=archived')).map((p) => p.id)
    expect(archivedProjects).toEqual(expect.arrayContaining([inTop.id, inSub.id, alreadyArchived.id]))

    expect((await call(ANA, 'POST', `/folders/${top.id}/restore`)).status).toBe(204)
    const active = (await projects(ANA)).map((p) => p.id)
    expect(active).toEqual(expect.arrayContaining([inTop.id, inSub.id]))
    expect(active).not.toContain(alreadyArchived.id) // archived separately, stays archived
  })
})
