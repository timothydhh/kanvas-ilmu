import { describe, expect, it } from 'vitest'
import type { AiStreamEvent } from '../shared/ai'
import { isApiError, type KanvasApi, type Project, type SaveStatus } from '../shared/api'
import { OP_SCHEMA_VERSION, type Op, type OpBatch } from '../shared/ops'
import { createMockApi, memoryStorage } from './index'

const rejects = async (p: Promise<unknown>) => p.then(() => { throw new Error('expected rejection') }, (e) => e)
async function code(p: Promise<unknown>) {
  const e = await rejects(p)
  expect(isApiError(e)).toBe(true)
  return e.code as string
}

async function setup(email = 'ana@example.com') {
  const api = createMockApi()
  await api.auth.signInWithEmail(email)
  const [ws] = await api.workspaces.list()
  const project = await api.projects.create({ workspaceId: ws.id, folderId: null, name: 'Bio', type: 'study' })
  const [board] = await api.boards.list(project.id)
  return { api, ws, project, board }
}

let n = 0
const last = <T,>(xs: T[]): T | undefined => xs[xs.length - 1]
const batch = (boardId: string, ops: Op[], baseVersion: number, id = `b${++n}`): OpBatch => ({
  batchId: id, schemaVersion: OP_SCHEMA_VERSION, boardId, author: { type: 'user', id: 'u' }, ops, state: 'applied', baseVersion, createdAt: new Date().toISOString(),
})
const addNode = (id: string, title = id): Op => ({ op: 'add_node', id, clusterId: null, kind: 'concept', title, x: 0, y: 0 })

describe('auth', () => {
  it('requires sign-in and notifies on change', async () => {
    const api = createMockApi()
    expect(await api.auth.getSession()).toBeNull()
    expect(await code(api.workspaces.list())).toBe('unauthorized')
    const seen: (string | null)[] = []
    api.auth.onSessionChange((s) => seen.push(s?.user.email ?? null))
    await api.auth.signInWithEmail('Ana@Example.com')
    expect((await api.auth.getSession())?.user.email).toBe('ana@example.com')
    await api.auth.signOut()
    expect(seen).toEqual(['ana@example.com', null])
  })
  it('rejects bad emails and expires sessions', async () => {
    let t = 1_000_000
    const api = createMockApi({ now: () => t })
    expect(await code(api.auth.signInWithEmail('nope'))).toBe('invalid_input')
    await api.auth.signInWithGoogle()
    t += 31 * 24 * 3600 * 1000
    expect(await api.auth.getSession()).toBeNull()
  })
  it('keeps the session and data across instances sharing storage', async () => {
    const storage = memoryStorage()
    const a = createMockApi({ storage })
    await a.auth.signInWithEmail('ana@example.com')
    const [ws] = await a.workspaces.list()
    await a.projects.create({ workspaceId: ws.id, folderId: null, name: 'Persisted', type: 'project' })
    const b = createMockApi({ storage })
    expect((await b.projects.list(ws.id)).map((p) => p.name)).toEqual(['Persisted'])
  })
})

describe('folders and projects', () => {
  it('nests, reorders, and cascades trash/restore', async () => {
    const { api, ws } = await setup()
    const f1 = await api.folders.create({ workspaceId: ws.id, parentId: null, name: 'Term 1' })
    const f2 = await api.folders.create({ workspaceId: ws.id, parentId: f1.id, name: 'Week 1' })
    expect(await code(api.folders.update(f1.id, { parentId: f2.id }))).toBe('invalid_input')
    const p = await api.projects.create({ workspaceId: ws.id, folderId: f2.id, name: 'Notes', type: 'study' })
    await api.folders.trash(f1.id)
    expect(await api.folders.list(ws.id)).toEqual([])
    expect((await api.projects.list(ws.id, { include: 'trashed' })).map((x) => x.id)).toEqual([p.id])
    await api.folders.restore(f1.id)
    expect((await api.folders.list(ws.id)).map((f) => f.name)).toEqual(['Term 1', 'Week 1'])
    expect((await api.projects.list(ws.id, { folderId: f2.id })).length).toBe(1)
  })
  it('creates a first board and filters pinned/limit', async () => {
    const { api, ws, project } = await setup()
    expect(project.role).toBe('owner')
    expect((await api.boards.list(project.id)).length).toBe(1)
    await api.projects.update(project.id, { pinned: true })
    expect((await api.projects.list(ws.id, { pinned: true })).length).toBe(1)
    expect((await api.projects.list(ws.id, { pinned: false })).length).toBe(0)
    expect(await code(api.projects.create({ workspaceId: ws.id, folderId: null, name: '  ', type: 'study' }))).toBe('invalid_input')
  })
})

describe('project dates (C-2 CalendarDate)', () => {
  it('stores calendar days as-is, rejects timestamps and impossible dates, and clears with null', async () => {
    const { api, ws, project } = await setup()
    expect((await api.projects.update(project.id, { examDate: '2026-12-10' })).examDate).toBe('2026-12-10')
    for (const bad of ['2026-12-09T17:00:00.000Z', '12/10/2026', '2026-02-31', '2026-13-01']) {
      expect(await code(api.projects.update(project.id, { examDate: bad }))).toBe('invalid_input')
    }
    expect((await api.projects.update(project.id, { name: 'Bio 2' })).examDate).toBe('2026-12-10')
    expect((await api.projects.update(project.id, { examDate: null })).examDate).toBeUndefined()
    const work = await api.projects.create({ workspaceId: ws.id, folderId: null, name: 'Launch', type: 'project', deadline: '2027-01-31' })
    expect(work.deadline).toBe('2027-01-31')
    expect((await api.projects.update(work.id, { deadline: null })).deadline).toBeUndefined()
  })
})

describe('boards.submitOps', () => {
  it('applies, bumps version, and is idempotent by batchId', async () => {
    const { api, board } = await setup()
    const b = batch(board.id, [addNode('a')], 0)
    expect(await api.boards.submitOps(b)).toEqual({ version: 1, duplicate: false })
    expect(await api.boards.submitOps(b)).toEqual({ version: 1, duplicate: true })
    expect(await code(api.boards.submitOps({ ...b, ops: [addNode('z')] }))).toBe('invalid_input')
    const got = await api.boards.get(board.id)
    expect(got.version).toBe(1)
    expect(got.snapshot.nodes.map((x) => x.id)).toEqual(['a'])
  })
  it('separates invalid_batch from conflict', async () => {
    const { api, board } = await setup()
    await api.boards.submitOps(batch(board.id, [addNode('a')], 0))
    const bad = await rejects(api.boards.submitOps(batch(board.id, [addNode('x', '')], 1)))
    expect(bad.code).toBe('invalid_batch')
    expect(bad.batchErrors.length).toBeGreaterThan(0)
    // Made at version 0 but 'a' now exists: the board moved.
    const stale = await rejects(api.boards.submitOps(batch(board.id, [addNode('a')], 0)))
    expect(stale.code).toBe('conflict')
    expect(stale.retryable).toBe(true)
    expect(await code(api.boards.submitOps(batch(board.id, [addNode('q')], 9)))).toBe('invalid_input')
    expect(await code(api.boards.submitOps({ ...batch(board.id, [addNode('q')], 1), state: 'proposed' }))).toBe('invalid_input')
  })
  it('keeps mastery private per user', async () => {
    const { api, board } = await setup()
    await api.boards.submitOps(batch(board.id, [addNode('a')], 0))
    await api.boards.setProgress(board.id, 'a', 'mastered')
    expect((await api.boards.get(board.id)).progress).toEqual({ a: 'mastered' })
    expect(await code(api.boards.setProgress(board.id, 'nope', 'new'))).toBe('not_found')
    await api.auth.signInWithEmail('bo@example.com')
    expect(await code(api.boards.get(board.id))).toBe('not_found')
  })
})

describe('sharing and roles', () => {
  async function shared(role: 'viewer' | 'editor') {
    const s = await setup()
    await s.api.sharing.invite(s.project.id, 'bo@example.com', role)
    await s.api.auth.signInWithEmail('bo@example.com')
    return s
  }
  it('viewer can read but not edit', async () => {
    const { api, project, board } = await shared('viewer')
    expect((await api.projects.get(project.id)).role).toBe('viewer')
    expect((await api.boards.get(board.id)).version).toBe(0)
    expect(await code(api.boards.submitOps(batch(board.id, [addNode('a')], 0)))).toBe('forbidden')
    expect(await code(api.sharing.invite(project.id, 'x@example.com', 'viewer'))).toBe('forbidden')
    expect((await api.workspaces.list()).length).toBe(2)
  })
  it('editor can edit; owner changes role live', async () => {
    const { api, project, board } = await shared('editor')
    expect(await api.boards.submitOps(batch(board.id, [addNode('a')], 0))).toMatchObject({ version: 1 })
    await api.auth.signInWithEmail('ana@example.com')
    await api.sharing.updateRole(project.id, 'user_bo_example_com', 'viewer')
    await api.auth.signInWithEmail('bo@example.com')
    expect(await code(api.boards.submitOps(batch(board.id, [addNode('b')], 1)))).toBe('forbidden')
  })
  it('invite links add the accepting user; members can leave; owner stays', async () => {
    const { api, project } = await setup()
    const link = await api.sharing.createInviteLink(project.id, 'editor')
    await api.auth.signInWithEmail('cy@example.com')
    const joined = await api.sharing.acceptInvite(link.url.split('/').pop()!)
    expect(joined.role).toBe('editor')
    expect(await code(api.sharing.acceptInvite('bad'))).toBe('not_found')
    expect(await code(api.sharing.removeMember(project.id, 'user_ana_example_com'))).toBe('invalid_input')
    await api.sharing.removeMember(project.id, 'user_cy_example_com')
    expect(await code(api.projects.get(project.id))).toBe('not_found')
  })
})

describe('save status', () => {
  it('goes saving → saved, offline, and error', async () => {
    const { api, ws } = await setup()
    const seen: SaveStatus[] = []
    api.status.subscribe((s) => seen.push(s))
    await api.folders.create({ workspaceId: ws.id, parentId: null, name: 'A' })
    expect(seen).toEqual(['saving', 'saved'])
    ;(api as ReturnType<typeof createMockApi>).mock.setOffline(true)
    expect(api.status.get()).toBe('offline')
    expect(await code(api.folders.create({ workspaceId: ws.id, parentId: null, name: 'B' }))).toBe('offline')
    ;(api as ReturnType<typeof createMockApi>).mock.setOffline(false)
    expect(api.status.get()).toBe('saved')
    ;(api as ReturnType<typeof createMockApi>).mock.failNextWrite()
    expect(await code(api.folders.create({ workspaceId: ws.id, parentId: null, name: 'C' }))).toBe('internal')
    expect(api.status.get()).toBe('error')
    await api.folders.create({ workspaceId: ws.id, parentId: null, name: 'D' })
    expect(api.status.get()).toBe('saved')
    expect((await api.folders.list(ws.id)).map((f) => f.name)).toEqual(['A', 'D']) // failed writes roll back
  })
})

async function collect(api: KanvasApi, req: Parameters<KanvasApi['ai']['run']>[0], signal?: AbortSignal) {
  const out: AiStreamEvent[] = []
  for await (const ev of api.ai.run(req, signal)) out.push(ev)
  return out
}

describe('ai.run', () => {
  it('streams a proposal that the board accepts', async () => {
    const { api, board } = await setup()
    const events = await collect(api, { kind: 'generate_map', boardId: board.id, baseVersion: 0, input: { kind: 'topic', topic: 'Photosynthesis' } })
    expect(events[0].type).toBe('job')
    const done = last(events)
    expect(done?.type).toBe('done')
    if (done?.type !== 'done' || !done.batch) throw new Error('unreachable')
    expect(done.batch.state).toBe('proposed')
    expect(events.filter((e) => e.type === 'ops').flatMap((e) => (e.type === 'ops' ? e.ops : []))).toEqual(done.batch.ops)
    // Nothing touched the board until it's submitted.
    expect((await api.boards.get(board.id)).snapshot.nodes).toEqual([])
    await api.boards.submitOps({ ...done.batch, state: 'applied' })
    expect((await api.boards.get(board.id)).snapshot.nodes.length).toBe(5)
    await api.ai.reportOutcome(events[0].type === 'job' ? events[0].jobId : '', { decision: 'accepted_all', proposedNodes: 5, acceptedNodes: 5 })
  })
  it('expands a node and imports markdown', async () => {
    const { api, board } = await setup()
    await api.boards.submitOps(batch(board.id, [addNode('a', 'Cell')], 0))
    const ex = await collect(api, { kind: 'expand_node', boardId: board.id, baseVersion: 1, nodeId: 'a', mode: 'example' })
    expect(last(ex)?.type).toBe('done')
    const md = await collect(api, { kind: 'import_markdown', boardId: board.id, baseVersion: 1, markdown: '# Unit 1\n- One\n- Two\n# Unit 2\n- Three' })
    const done = last(md)
    expect(done?.type === 'done' && done.batch?.ops.filter((o: Op) => o.op === 'add_cluster').length).toBe(2)
    const empty = await collect(api, { kind: 'import_markdown', boardId: board.id, baseVersion: 1, markdown: 'no list here' })
    expect(last(empty)).toMatchObject({ type: 'error', code: 'input_unreadable' })
  })
  it('cancels and enforces roles', async () => {
    const { api, board } = await setup()
    const ac = new AbortController()
    ac.abort()
    const events = await collect(api, { kind: 'generate_map', boardId: board.id, baseVersion: 0, input: { kind: 'topic', topic: 'x' } }, ac.signal)
    expect(last(events)).toMatchObject({ type: 'error', code: 'cancelled' })
    await api.auth.signInWithEmail('bo@example.com')
    expect(await code(collect(api, { kind: 'generate_map', boardId: board.id, baseVersion: 0, input: { kind: 'topic', topic: 'x' } }))).toBe('not_found')
  })
})

describe('seed', () => {
  it('can give new users a welcome project', async () => {
    const api = createMockApi({ seedDemo: true })
    await api.auth.signInWithGoogle()
    const [ws] = await api.workspaces.list()
    const projects: Project[] = await api.projects.list(ws.id)
    expect(projects.map((p) => p.name)).toEqual(['Welcome to Kanvas'])
    const [b] = await api.boards.list(projects[0].id)
    expect((await api.boards.get(b.id)).snapshot.nodes.length).toBeGreaterThan(0)
  })
})
