/**
 * C-2 contract tests (Track B, B0.8): one suite every `KanvasApi` implementation must pass.
 *
 * Runs against
 *   - the mock (`src/api/mockApi.contract.test.ts`, root `npm test`), and
 *   - the real client talking to the real server over PGlite (`server/src/contract/api.contract.test.ts`, server `npm test`).
 *
 * It checks behaviour the app relies on (shapes, roles, error codes, idempotency, save status), not
 * implementation details. A case an implementation can't pass yet is listed in its harness's `skip`
 * with the reason, so the gap stays visible instead of silently diverging.
 *
 * This file runs in both test runners, which use different vitest versions, so it doesn't import
 * vitest: the runner passes in `describe`, `it` and `expect`. No DOM- or Node-only APIs here.
 */
import { isApiError, type ApiErrorCode, type KanvasApi, type SaveStatus } from './api'
import { OP_SCHEMA_VERSION, type Op, type OpBatch } from './ops'
import type { Id } from './types'

// ---------------------------------------------------------------- harness

export interface ContractUser {
  api: KanvasApi
  id: Id
  email: string
}

export interface ApiContractHarness {
  /** A signed-in user with a fresh account (and so their own workspace). The same label gives the same user. */
  user(label: string): Promise<ContractUser>
  /** The email `user(label)` signs in with, known before that user has signed up (for email invites). */
  emailOf(label: string): string
  /** A client with nobody signed in. */
  signedOut(): KanvasApi
}

export type ContractCase = (typeof CASES)[number]

export interface ApiContractOptions {
  /** Cases this implementation doesn't pass yet, with the reason (shown in the test name). */
  skip?: Partial<Record<ContractCase, string>>
}

/** The bits of a test runner the suite needs. Vitest's own `describe`, `it` and `expect` fit. */
export interface TestKit {
  describe(name: string, fn: () => void): void
  it: { (name: string, fn: () => Promise<void>, timeout?: number): void; skip(name: string, fn: () => Promise<void>): void }
  expect(actual: unknown): Matchers
}
interface Matchers {
  toBe(expected: unknown): void
  toEqual(expected: unknown): void
  toMatchObject(expected: object): void
  toHaveLength(n: number): void
  toContain(item: unknown): void
  toBeGreaterThan(n: number): void
  not: { toBe(expected: unknown): void; toContain(item: unknown): void }
}

const CASES = [
  'auth: signed out, every call rejects with unauthorized',
  'auth: getSession returns the signed-in user',
  'workspaces: a new user has one workspace they own',
  'folders: create, list in order, rename, move and reorder',
  'folders: archive and trash cascade to sub-folders and projects; restore undoes them',
  'folders: invalid input and unknown ids',
  'projects: create returns the project and its first board',
  'projects: get and update (name, pinned, dates, folder)',
  'projects: list filters (folder, pinned, include, limit) and orders by updatedAt',
  'projects: pinned is per user, and viewers can pin',
  'projects: archive, trash and restore',
  'projects: invalid input and unknown ids',
  'boards: create, rename, list and get',
  'boards: submitOps applies a batch and bumps the version',
  'boards: submitOps is idempotent by batchId',
  'boards: submitOps rejects invalid batches with invalid_batch and batchErrors',
  'boards: submitOps with a stale baseVersion applies when still valid, conflicts when the board moved',
  'boards: submitOps rejects non-applied batches and impossible baseVersions',
  'boards: submitOps rejects a malformed baseVersion with invalid_batch',
  'boards: setProgress is private per user and drives study progress',
  'boards: work project progress is task completion',
  'roles: viewers read but cannot write; strangers see not_found',
  'sharing: email invite shows a pending member who joins on sign-in',
  'sharing: invite links, role changes and removing members',
  'sharing: only the owner manages members; the owner stays',
  'files: upload and get a file',
  'files: access follows the project role',
  'ai: reportOutcome rejects an invalid outcome with invalid_input',
  'ai: reportOutcome on an unknown job is not_found',
  'status: writes go saving → saved; refused writes do not flip it to error',
  'errors: every rejection is an ApiError',
] as const

// ---------------------------------------------------------------- helpers

/** Well-formed but unused, so every implementation answers not_found (the server checks UUID shape first). */
export const MISSING_ID = '00000000-0000-4000-8000-000000000000'

let seq = 0
/** Batch and op ids. Board content ids are free-form strings; UUID-shaped ones work everywhere. */
function uid(): Id {
  seq++
  const rand = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0')
  return `${rand}-0000-4000-8000-${seq.toString(16).padStart(12, '0')}`
}

function batch(boardId: Id, baseVersion: number, ops: Op[], over: Partial<OpBatch> = {}): OpBatch {
  return {
    batchId: uid(),
    schemaVersion: OP_SCHEMA_VERSION,
    boardId,
    author: { type: 'user', id: 'contract' },
    ops,
    state: 'applied',
    baseVersion,
    createdAt: '2026-12-03T10:00:00.000Z',
    ...over,
  }
}

const addNode = (id: Id, kind: 'concept' | 'task' | 'note' = 'concept', title = 'Node'): Op => ({ op: 'add_node', id, clusterId: null, kind, title, x: 0, y: 0 })

/** Awaits a rejection and returns it, failing if the call resolved. */
async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error('expected the call to reject, but it resolved')
}

// ---------------------------------------------------------------- the suite

export function describeApiContract(name: string, setup: () => Promise<ApiContractHarness>, t: TestKit, options: ApiContractOptions = {}) {
  const { describe, expect } = t

  /** Expects `p` to reject with an ApiError of `code`. Returns the error for further checks. */
  async function rejectsWith(p: Promise<unknown>, code: ApiErrorCode) {
    const e = await rejection(p)
    expect(isApiError(e)).toBe(true)
    expect(e).toMatchObject({ kind: 'api_error', code })
    return e as { retryable: boolean; batchErrors?: unknown[]; message: string }
  }

  const test = (c: ContractCase, fn: (h: ApiContractHarness) => Promise<void>) => {
    const reason = options.skip?.[c]
    if (reason) t.it.skip(`${c} [skipped: ${reason}]`, async () => {})
    else t.it(c, async () => fn(await setup()), 30_000)
  }

  async function workspace(api: KanvasApi): Promise<Id> {
    const list = await api.workspaces.list()
    const own = list.find((w) => w.role === 'owner')
    if (!own) throw new Error('signed-in user has no workspace of their own')
    return own.id
  }

  /** A fresh project owned by `owner`, and its first board. */
  async function project(owner: ContractUser, input: { name?: string; type?: 'study' | 'project'; folderId?: Id | null } = {}) {
    const ws = await workspace(owner.api)
    const p = await owner.api.projects.create({ workspaceId: ws, folderId: input.folderId ?? null, name: input.name ?? 'Contract', type: input.type ?? 'study' })
    const [board] = await owner.api.boards.list(p.id)
    return { ws, project: p, board }
  }

  /** `member` joins `p` with `role` through an invite link. */
  async function join(owner: ContractUser, member: ContractUser, projectId: Id, role: 'viewer' | 'commenter' | 'editor') {
    const link = await owner.api.sharing.createInviteLink(projectId, role)
    const token = link.url.split('/').pop() ?? ''
    return member.api.sharing.acceptInvite(token)
  }

  describe(`C-2 KanvasApi contract: ${name}`, () => {
    // ---------------------------------------------------------- auth & workspaces
    test('auth: signed out, every call rejects with unauthorized', async (h) => {
      const api = h.signedOut()
      expect(await api.auth.getSession()).toBe(null)
      await rejectsWith(api.workspaces.list(), 'unauthorized')
      await rejectsWith(api.projects.get(MISSING_ID), 'unauthorized')
      await rejectsWith(api.boards.get(MISSING_ID), 'unauthorized')
      await rejectsWith(api.folders.create({ workspaceId: MISSING_ID, parentId: null, name: 'x' }), 'unauthorized')
    })

    test('auth: getSession returns the signed-in user', async (h) => {
      const ana = await h.user('ana')
      const s = await ana.api.auth.getSession()
      expect(s).toMatchObject({ user: { id: ana.id, email: ana.email } })
      expect(typeof s?.user.name).toBe('string')
      expect(Number.isNaN(Date.parse(s?.expiresAt ?? ''))).toBe(false)
    })

    test('workspaces: a new user has one workspace they own', async (h) => {
      const ana = await h.user('ana')
      const list = await ana.api.workspaces.list()
      expect(list).toHaveLength(1)
      expect(list[0]).toMatchObject({ role: 'owner' })
      expect(typeof list[0].name).toBe('string')
    })

    // ---------------------------------------------------------- folders
    test('folders: create, list in order, rename, move and reorder', async (h) => {
      const ana = await h.user('ana')
      const ws = await workspace(ana.api)
      const a = await ana.api.folders.create({ workspaceId: ws, parentId: null, name: '  Semester 1 ' })
      expect(a).toMatchObject({ workspaceId: ws, parentId: null, name: 'Semester 1' })
      expect(a.archivedAt).toBe(undefined)
      const b = await ana.api.folders.create({ workspaceId: ws, parentId: null, name: 'Semester 2' })
      expect(b.order).toBeGreaterThan(a.order)
      const child = await ana.api.folders.create({ workspaceId: ws, parentId: a.id, name: 'NLP' })
      expect(child.parentId).toBe(a.id)

      expect((await ana.api.folders.list(ws)).map((f) => f.id).filter((id) => id !== child.id)).toEqual([a.id, b.id])

      expect(await ana.api.folders.update(a.id, { name: 'Sem 1' })).toMatchObject({ id: a.id, name: 'Sem 1' })
      expect(await ana.api.folders.update(a.id, { order: b.order + 1 })).toMatchObject({ order: b.order + 1 })
      expect((await ana.api.folders.list(ws)).map((f) => f.id).filter((id) => id !== child.id)).toEqual([b.id, a.id])
      expect(await ana.api.folders.update(child.id, { parentId: b.id })).toMatchObject({ parentId: b.id })
      expect(await ana.api.folders.update(child.id, { parentId: null })).toMatchObject({ parentId: null })
    })

    test('folders: archive and trash cascade to sub-folders and projects; restore undoes them', async (h) => {
      const ana = await h.user('ana')
      const ws = await workspace(ana.api)
      const root = await ana.api.folders.create({ workspaceId: ws, parentId: null, name: 'Root' })
      const sub = await ana.api.folders.create({ workspaceId: ws, parentId: root.id, name: 'Sub' })
      const inSub = await ana.api.projects.create({ workspaceId: ws, folderId: sub.id, name: 'In sub', type: 'study' })
      const archivedBefore = await ana.api.projects.create({ workspaceId: ws, folderId: sub.id, name: 'Archived before', type: 'study' })
      await ana.api.projects.archive(archivedBefore.id)
      await tick() // restore matches on the archive timestamp: keep the two apart

      await ana.api.folders.archive(root.id)
      expect((await ana.api.folders.list(ws)).map((f) => f.id)).toEqual([])
      expect((await ana.api.folders.list(ws, 'archived')).map((f) => f.id).sort()).toEqual([root.id, sub.id].sort())
      expect((await ana.api.projects.list(ws)).map((p) => p.id)).not.toContain(inSub.id)
      const archived = (await ana.api.projects.list(ws, { include: 'archived' })).map((p) => p.id)
      expect(archived).toContain(inSub.id)

      await ana.api.folders.restore(root.id)
      expect((await ana.api.folders.list(ws)).map((f) => f.id).sort()).toEqual([root.id, sub.id].sort())
      expect((await ana.api.projects.list(ws)).map((p) => p.id)).toContain(inSub.id)
      // Archived separately, so it stays archived.
      expect((await ana.api.projects.list(ws, { include: 'archived' })).map((p) => p.id)).toEqual([archivedBefore.id])

      await ana.api.folders.trash(sub.id)
      expect((await ana.api.folders.list(ws, 'trashed')).map((f) => f.id)).toEqual([sub.id])
      expect((await ana.api.folders.list(ws)).map((f) => f.id)).toEqual([root.id])
      expect((await ana.api.projects.list(ws, { include: 'trashed' })).map((p) => p.id).sort()).toEqual([inSub.id, archivedBefore.id].sort())
      await ana.api.folders.restore(sub.id)
      expect((await ana.api.folders.list(ws, 'trashed'))).toEqual([])
    })

    test('folders: invalid input and unknown ids', async (h) => {
      const ana = await h.user('ana')
      const bo = await h.user('bo')
      const ws = await workspace(ana.api)
      await rejectsWith(ana.api.folders.create({ workspaceId: ws, parentId: null, name: '   ' }), 'invalid_input')
      await rejectsWith(ana.api.folders.create({ workspaceId: ws, parentId: MISSING_ID, name: 'x' }), 'not_found')
      await rejectsWith(ana.api.folders.update(MISSING_ID, { name: 'x' }), 'not_found')
      await rejectsWith(ana.api.folders.archive(MISSING_ID), 'not_found')
      const a = await ana.api.folders.create({ workspaceId: ws, parentId: null, name: 'A' })
      const child = await ana.api.folders.create({ workspaceId: ws, parentId: a.id, name: 'Child' })
      await rejectsWith(ana.api.folders.update(a.id, { parentId: child.id }), 'invalid_input') // into its own sub-folder
      await rejectsWith(ana.api.folders.update(a.id, { parentId: a.id }), 'invalid_input')
      // Someone else's workspace.
      await rejection(bo.api.folders.create({ workspaceId: ws, parentId: null, name: 'Intruder' })).then((e) => expect(isApiError(e) && ['forbidden', 'not_found'].includes(e.code)).toBe(true))
      expect((await ana.api.folders.list(ws)).map((f) => f.name).sort()).toEqual(['A', 'Child'])
    })

    // ---------------------------------------------------------- projects
    test('projects: create returns the project and its first board', async (h) => {
      const ana = await h.user('ana')
      const ws = await workspace(ana.api)
      const p = await ana.api.projects.create({ workspaceId: ws, folderId: null, name: ' NLP ', type: 'study', examDate: '2026-12-10' })
      expect(p).toMatchObject({ workspaceId: ws, folderId: null, name: 'NLP', type: 'study', examDate: '2026-12-10', pinned: false, progress: 0, role: 'owner' })
      expect(p.deadline).toBe(undefined)
      expect(p.archivedAt).toBe(undefined)
      expect(p.trashedAt).toBe(undefined)
      expect(p.members).toEqual([expect_member(ana.id)])
      expect(Number.isNaN(Date.parse(p.updatedAt))).toBe(false)
      const boards = await ana.api.boards.list(p.id)
      expect(boards).toHaveLength(1)
      expect(boards[0]).toMatchObject({ projectId: p.id, version: 0 })
      const work = await ana.api.projects.create({ workspaceId: ws, folderId: null, name: 'Thesis', type: 'project', deadline: '2027-01-31' })
      expect(work).toMatchObject({ type: 'project', deadline: '2027-01-31' })
    })

    /** `members` entries carry userId and name; we only pin the id. */
    function expect_member(userId: Id) {
      return { userId, name: anyString }
    }

    test('projects: get and update (name, pinned, dates, folder)', async (h) => {
      const ana = await h.user('ana')
      const { ws, project: p } = await project(ana)
      expect(normalize(await ana.api.projects.get(p.id))).toEqual(normalize(p))

      const folder = await ana.api.folders.create({ workspaceId: ws, parentId: null, name: 'F' })
      const u = await ana.api.projects.update(p.id, { name: 'Renamed', pinned: true, examDate: '2027-02-28', folderId: folder.id })
      expect(u).toMatchObject({ id: p.id, name: 'Renamed', pinned: true, examDate: '2027-02-28', folderId: folder.id })
      expect(u.updatedAt >= p.updatedAt).toBe(true)
      const cleared = await ana.api.projects.update(p.id, { examDate: null, folderId: null })
      expect(cleared.examDate).toBe(undefined)
      expect(cleared).toMatchObject({ folderId: null, name: 'Renamed', pinned: true }) // omitted keys stay
      expect(await ana.api.projects.get(p.id)).toMatchObject({ name: 'Renamed', folderId: null })
      expect((await ana.api.projects.get(p.id)).examDate).toBe(undefined)
    })

    test('projects: list filters (folder, pinned, include, limit) and orders by updatedAt', async (h) => {
      const ana = await h.user('ana')
      const ws = await workspace(ana.api)
      const folder = await ana.api.folders.create({ workspaceId: ws, parentId: null, name: 'F' })
      const one = await ana.api.projects.create({ workspaceId: ws, folderId: null, name: 'One', type: 'study' })
      const two = await ana.api.projects.create({ workspaceId: ws, folderId: folder.id, name: 'Two', type: 'project' })
      const three = await ana.api.projects.create({ workspaceId: ws, folderId: null, name: 'Three', type: 'study' })
      await tick()
      await ana.api.projects.update(one.id, { name: 'One again' }) // now the most recently updated
      await ana.api.projects.update(one.id, { pinned: true })

      const ids = async (q?: Parameters<KanvasApi['projects']['list']>[1]) => (await ana.api.projects.list(ws, q)).map((p) => p.id)
      expect((await ids())[0]).toBe(one.id)
      expect((await ids()).sort()).toEqual([one.id, two.id, three.id].sort())
      expect((await ids({ folderId: null })).sort()).toEqual([one.id, three.id].sort())
      expect(await ids({ folderId: folder.id })).toEqual([two.id])
      expect(await ids({ pinned: true })).toEqual([one.id])
      expect((await ids({ pinned: false })).sort()).toEqual([two.id, three.id].sort())
      expect(await ids({ limit: 1 })).toEqual([one.id])
      expect(await ids({ include: 'archived' })).toEqual([])
      // A board edit counts as updating its project.
      await tick()
      const [twoBoard] = await ana.api.boards.list(two.id)
      await ana.api.boards.submitOps(batch(twoBoard.id, 0, [addNode(uid())]))
      expect((await ids())[0]).toBe(two.id)
    })

    test('projects: pinned is per user, and viewers can pin', async (h) => {
      const ana = await h.user('ana')
      const vic = await h.user('vic')
      const { ws, project: p } = await project(ana)
      await join(ana, vic, p.id, 'viewer')
      expect((await vic.api.projects.update(p.id, { pinned: true })).pinned).toBe(true)
      expect((await ana.api.projects.get(p.id)).pinned).toBe(false)
      expect(await ana.api.projects.list(ws, { pinned: true })).toEqual([])
      await rejectsWith(vic.api.projects.update(p.id, { name: 'x', pinned: false }), 'forbidden') // other fields still need editor
    })

    test('projects: archive, trash and restore', async (h) => {
      const ana = await h.user('ana')
      const { ws, project: p } = await project(ana)
      const ids = async (include?: 'active' | 'archived' | 'trashed') => (await ana.api.projects.list(ws, include ? { include } : {})).map((x) => x.id)
      await ana.api.projects.archive(p.id)
      expect(await ids()).not.toContain(p.id)
      expect(await ids('archived')).toEqual([p.id])
      expect(typeof (await ana.api.projects.get(p.id)).archivedAt).toBe('string')
      await ana.api.projects.trash(p.id)
      expect(await ids('trashed')).toEqual([p.id])
      expect(await ids('archived')).toEqual([]) // trashed wins over archived
      await ana.api.projects.restore(p.id)
      expect(await ids()).toEqual([p.id])
      const back = await ana.api.projects.get(p.id)
      expect(back.archivedAt).toBe(undefined)
      expect(back.trashedAt).toBe(undefined)
    })

    test('projects: invalid input and unknown ids', async (h) => {
      const ana = await h.user('ana')
      const bo = await h.user('bo')
      const { ws, project: p } = await project(ana)
      await rejectsWith(ana.api.projects.create({ workspaceId: ws, folderId: null, name: '', type: 'study' }), 'invalid_input')
      await rejectsWith(ana.api.projects.create({ workspaceId: ws, folderId: null, name: 'x'.repeat(101), type: 'study' }), 'invalid_input')
      await rejectsWith(ana.api.projects.create({ workspaceId: ws, folderId: null, name: 'x', type: 'exam' as never }), 'invalid_input')
      await rejectsWith(ana.api.projects.create({ workspaceId: ws, folderId: null, name: 'x', type: 'study', examDate: '2026-02-30' }), 'invalid_input')
      await rejectsWith(ana.api.projects.create({ workspaceId: ws, folderId: null, name: 'x', type: 'study', examDate: '2026-12-10T00:00:00Z' }), 'invalid_input')
      await rejectsWith(ana.api.projects.create({ workspaceId: ws, folderId: MISSING_ID, name: 'x', type: 'study' }), 'not_found')
      await rejectsWith(ana.api.projects.update(p.id, { deadline: '10/12/2026' }), 'invalid_input')
      await rejectsWith(ana.api.projects.get(MISSING_ID), 'not_found')
      await rejectsWith(ana.api.projects.update(MISSING_ID, { name: 'x' }), 'not_found')
      // Not a member: not_found, so ids don't leak.
      await rejectsWith(bo.api.projects.get(p.id), 'not_found')
      await rejectsWith(bo.api.projects.archive(p.id), 'not_found')
      await rejection(bo.api.projects.create({ workspaceId: ws, folderId: null, name: 'Intruder', type: 'study' })).then((e) => expect(isApiError(e) && ['forbidden', 'not_found'].includes(e.code)).toBe(true))
      expect((await ana.api.projects.list(ws)).map((x) => x.name)).toEqual(['Contract'])
    })

    // ---------------------------------------------------------- boards
    test('boards: create, rename, list and get', async (h) => {
      const ana = await h.user('ana')
      const { project: p, board: first } = await project(ana)
      const b = await ana.api.boards.create(p.id, ' Week 2 ')
      expect(b).toMatchObject({ projectId: p.id, name: 'Week 2', version: 0 })
      expect((await ana.api.boards.list(p.id)).map((x) => x.id)).toEqual([first.id, b.id])
      const r = await ana.api.boards.rename(b.id, 'Week two')
      expect(r).toMatchObject({ id: b.id, name: 'Week two', version: 0 })
      const full = await ana.api.boards.get(b.id)
      expect(full).toMatchObject({ id: b.id, projectId: p.id, name: 'Week two', version: 0, progress: {} })
      expect(full.snapshot).toMatchObject({ clusters: [], nodes: [], edges: [] })
      await rejectsWith(ana.api.boards.rename(b.id, '  '), 'invalid_input')
      await rejectsWith(ana.api.boards.create(p.id, ''), 'invalid_input')
      await rejectsWith(ana.api.boards.get(MISSING_ID), 'not_found')
      await rejectsWith(ana.api.boards.list(MISSING_ID), 'not_found')
    })

    test('boards: submitOps applies a batch and bumps the version', async (h) => {
      const ana = await h.user('ana')
      const { board } = await project(ana)
      const n1 = uid()
      const n2 = uid()
      const e1 = uid()
      const r1 = await ana.api.boards.submitOps(batch(board.id, 0, [addNode(n1, 'concept', 'Attention'), addNode(n2), { op: 'add_edge', id: e1, from: n1, to: n2, label: 'prerequisite of' }]))
      expect(r1).toEqual({ version: 1, duplicate: false })
      const r2 = await ana.api.boards.submitOps(batch(board.id, 1, [{ op: 'move_nodes', moves: [{ id: n1, x: 120, y: -40 }] }, { op: 'update_node', id: n2, patch: { title: 'Softmax' } }]))
      expect(r2).toEqual({ version: 2, duplicate: false })
      const full = await ana.api.boards.get(board.id)
      expect(full.version).toBe(2)
      expect(full.snapshot.nodes.find((n) => n.id === n1)).toMatchObject({ title: 'Attention', x: 120, y: -40, kind: 'concept', clusterId: null })
      expect(full.snapshot.nodes.find((n) => n.id === n2)).toMatchObject({ title: 'Softmax' })
      expect(full.snapshot.edges).toEqual([{ id: e1, from: n1, to: n2, label: 'prerequisite of' }])
      expect((await ana.api.boards.list(full.projectId))[0].version).toBe(2)
    })

    test('boards: submitOps is idempotent by batchId', async (h) => {
      const ana = await h.user('ana')
      const { board } = await project(ana)
      const b = batch(board.id, 0, [addNode(uid())])
      expect(await ana.api.boards.submitOps(b)).toEqual({ version: 1, duplicate: false })
      expect(await ana.api.boards.submitOps(b)).toEqual({ version: 1, duplicate: true })
      expect((await ana.api.boards.get(board.id)).snapshot.nodes).toHaveLength(1)
      const e = await rejectsWith(ana.api.boards.submitOps({ ...b, ops: [addNode(uid())] }), 'invalid_input')
      expect(e.retryable).toBe(false)
      expect((await ana.api.boards.get(board.id)).version).toBe(1)
    })

    test('boards: submitOps rejects invalid batches with invalid_batch and batchErrors', async (h) => {
      const ana = await h.user('ana')
      const { board } = await project(ana)
      const n = uid()
      await ana.api.boards.submitOps(batch(board.id, 0, [addNode(n)]))
      // Current version, and still wrong: a duplicate id and an edge to nothing.
      const e = await rejectsWith(ana.api.boards.submitOps(batch(board.id, 1, [addNode(n)])), 'invalid_batch')
      expect(e.retryable).toBe(false)
      expect(Array.isArray(e.batchErrors) && e.batchErrors.length > 0).toBe(true)
      expect(e.batchErrors?.[0]).toMatchObject({ code: 'duplicate_id' })
      await rejectsWith(ana.api.boards.submitOps(batch(board.id, 1, [{ op: 'add_edge', id: uid(), from: n, to: uid(), label: 'prerequisite of' }])), 'invalid_batch')
      await rejectsWith(ana.api.boards.submitOps(batch(board.id, 1, [addNode(uid())], { schemaVersion: 999 })), 'invalid_batch')
      expect((await ana.api.boards.get(board.id)).version).toBe(1)
    })

    test('boards: submitOps with a stale baseVersion applies when still valid, conflicts when the board moved', async (h) => {
      const ana = await h.user('ana')
      const { board } = await project(ana)
      const a = uid()
      const b = uid()
      await ana.api.boards.submitOps(batch(board.id, 0, [addNode(a), addNode(b)]))
      await ana.api.boards.submitOps(batch(board.id, 1, [{ op: 'delete_node', id: a }]))
      // Made at v1, still valid at v2: last write wins.
      expect(await ana.api.boards.submitOps(batch(board.id, 1, [{ op: 'update_node', id: b, patch: { title: 'Kept' } }]))).toEqual({ version: 3, duplicate: false })
      // Made at v1 against a node deleted since: the board moved.
      const e = await rejectsWith(ana.api.boards.submitOps(batch(board.id, 1, [{ op: 'update_node', id: a, patch: { title: 'Gone' } }])), 'conflict')
      expect(e.retryable).toBe(true)
      expect((await ana.api.boards.get(board.id)).version).toBe(3)
    })

    test('boards: submitOps rejects non-applied batches and impossible baseVersions', async (h) => {
      const ana = await h.user('ana')
      const { board } = await project(ana)
      await rejectsWith(ana.api.boards.submitOps(batch(board.id, 0, [addNode(uid())], { state: 'proposed' })), 'invalid_input')
      await rejectsWith(ana.api.boards.submitOps(batch(board.id, 5, [addNode(uid())])), 'invalid_input')
      await rejectsWith(ana.api.boards.submitOps(batch(MISSING_ID, 0, [addNode(uid())])), 'not_found')
      expect((await ana.api.boards.get(board.id)).version).toBe(0)
    })

    test('boards: submitOps rejects a malformed baseVersion with invalid_batch', async (h) => {
      // validateBatch owns this check, so it is the batch that's wrong (C-2: invalid_batch with batchErrors).
      const ana = await h.user('ana')
      const { board } = await project(ana)
      const e = await rejectsWith(ana.api.boards.submitOps(batch(board.id, -1, [addNode(uid())])), 'invalid_batch')
      expect(e.batchErrors?.[0]).toMatchObject({ code: 'invalid_value' })
    })

    test('boards: setProgress is private per user and drives study progress', async (h) => {
      const ana = await h.user('ana')
      const bo = await h.user('bo')
      const { project: p, board } = await project(ana, { type: 'study' })
      const c1 = uid()
      const c2 = uid()
      const note = uid()
      await ana.api.boards.submitOps(batch(board.id, 0, [addNode(c1, 'concept'), addNode(c2, 'concept'), addNode(note, 'note')]))
      await join(ana, bo, p.id, 'viewer')

      await ana.api.boards.setProgress(board.id, c1, 'mastered')
      await ana.api.boards.setProgress(board.id, note, 'learning') // any node, but only concepts count
      await bo.api.boards.setProgress(board.id, c2, 'review') // viewers keep their own progress too
      expect((await ana.api.boards.get(board.id)).progress).toEqual({ [c1]: 'mastered', [note]: 'learning' })
      expect((await bo.api.boards.get(board.id)).progress).toEqual({ [c2]: 'review' })
      expect((await ana.api.projects.get(p.id)).progress).toBe(0.5)
      expect((await bo.api.projects.get(p.id)).progress).toBe(0)
      await ana.api.boards.setProgress(board.id, c1, 'learning') // overwrite
      expect((await ana.api.boards.get(board.id)).progress[c1]).toBe('learning')
      expect((await ana.api.boards.get(board.id)).version).toBe(1) // progress isn't a board edit

      await rejectsWith(ana.api.boards.setProgress(board.id, uid(), 'mastered'), 'not_found')
      await rejectsWith(ana.api.boards.setProgress(board.id, c1, 'expert' as never), 'invalid_input')
      await rejectsWith(ana.api.boards.setProgress(MISSING_ID, c1, 'mastered'), 'not_found')
    })

    test('boards: work project progress is task completion', async (h) => {
      const ana = await h.user('ana')
      const { project: p, board } = await project(ana, { type: 'project' })
      const t1 = uid()
      const t2 = uid()
      await ana.api.boards.submitOps(batch(board.id, 0, [addNode(t1, 'task'), addNode(t2, 'task'), addNode(uid(), 'concept')]))
      expect((await ana.api.projects.get(p.id)).progress).toBe(0)
      await ana.api.boards.submitOps(batch(board.id, 1, [{ op: 'update_node', id: t1, patch: { fields: { taskStatus: 'done' } } }]))
      expect((await ana.api.projects.get(p.id)).progress).toBe(0.5)
    })

    // ---------------------------------------------------------- roles
    test('roles: viewers read but cannot write; strangers see not_found', async (h) => {
      const ana = await h.user('ana')
      const vic = await h.user('vic')
      const com = await h.user('com')
      const ed = await h.user('ed')
      const stranger = await h.user('stranger')
      const { project: p, board } = await project(ana)
      expect((await join(ana, vic, p.id, 'viewer')).role).toBe('viewer')
      expect((await join(ana, com, p.id, 'commenter')).role).toBe('commenter')
      expect((await join(ana, ed, p.id, 'editor')).role).toBe('editor')

      expect((await vic.api.projects.get(p.id)).role).toBe('viewer')
      expect((await vic.api.boards.get(board.id)).id).toBe(board.id)
      expect((await vic.api.boards.list(p.id)).map((b) => b.id)).toEqual([board.id])
      for (const u of [vic, com]) {
        await rejectsWith(u.api.boards.submitOps(batch(board.id, 0, [addNode(uid())])), 'forbidden')
        await rejectsWith(u.api.boards.rename(board.id, 'x'), 'forbidden')
        await rejectsWith(u.api.boards.create(p.id, 'x'), 'forbidden')
        await rejectsWith(u.api.projects.update(p.id, { name: 'x' }), 'forbidden')
      }
      expect(await ed.api.boards.submitOps(batch(board.id, 0, [addNode(uid())]))).toEqual({ version: 1, duplicate: false })
      expect((await ed.api.projects.update(p.id, { name: 'By editor' })).name).toBe('By editor')
      await rejectsWith(ed.api.projects.archive(p.id), 'forbidden') // owner only
      await rejectsWith(ed.api.projects.trash(p.id), 'forbidden')

      await rejectsWith(stranger.api.projects.get(p.id), 'not_found')
      await rejectsWith(stranger.api.boards.get(board.id), 'not_found')
      await rejectsWith(stranger.api.boards.list(p.id), 'not_found')
      await rejectsWith(stranger.api.boards.submitOps(batch(board.id, 1, [addNode(uid())])), 'not_found')
      await rejectsWith(stranger.api.sharing.listMembers(p.id), 'not_found')

      // Shared projects show up for the member, in the owner's workspace.
      const shared = (await vic.api.workspaces.list()).find((w) => w.role !== 'owner')
      expect(shared).toMatchObject({ role: 'viewer' })
      expect((await vic.api.projects.list(shared?.id ?? '')).map((x) => x.id)).toEqual([p.id])
    })

    // ---------------------------------------------------------- sharing
    test('sharing: email invite shows a pending member who joins on sign-in', async (h) => {
      const ana = await h.user('ana')
      const { project: p } = await project(ana)
      const email = h.emailOf('newbie')
      const m = await ana.api.sharing.invite(p.id, email, 'editor')
      expect(m).toMatchObject({ email, role: 'editor', pending: true })
      const listed = await ana.api.sharing.listMembers(p.id)
      expect(listed.map((x) => [x.email, x.role, x.pending]).sort()).toEqual([[ana.email, 'owner', false], [email, 'editor', true]].sort())
      expect((await ana.api.projects.get(p.id)).members.map((x) => x.userId)).toEqual([ana.id]) // pending members aren't in the preview
      const again = await rejectsWith(ana.api.sharing.invite(p.id, email.toUpperCase(), 'viewer'), 'conflict')
      expect(again.retryable).toBe(false)
      await rejectsWith(ana.api.sharing.invite(p.id, 'not-an-email', 'viewer'), 'invalid_input')
      await rejectsWith(ana.api.sharing.invite(p.id, h.emailOf('x'), 'owner' as never), 'invalid_input')

      const newbie = await h.user('newbie')
      expect((await newbie.api.projects.get(p.id)).role).toBe('editor')
      const after = await ana.api.sharing.listMembers(p.id)
      expect(after.find((x) => x.email === email)).toMatchObject({ userId: newbie.id, role: 'editor', pending: false })
    })

    test('sharing: invite links, role changes and removing members', async (h) => {
      const ana = await h.user('ana')
      const bo = await h.user('bo')
      const cy = await h.user('cy')
      const { project: p } = await project(ana)
      const link = await ana.api.sharing.createInviteLink(p.id, 'commenter')
      expect(link.role).toBe('commenter')
      expect(typeof link.url).toBe('string')
      if (link.expiresAt !== undefined) expect(Date.parse(link.expiresAt) > Date.now()).toBe(true)
      const token = link.url.split('/').pop() ?? ''
      const joined = await bo.api.sharing.acceptInvite(token)
      expect(joined).toMatchObject({ id: p.id, role: 'commenter' })
      expect((await ana.api.projects.get(p.id)).members.map((x) => x.userId).sort()).toEqual([ana.id, bo.id].sort())
      await rejectsWith(cy.api.sharing.acceptInvite('no-such-invite-token-0000000000'), 'not_found')

      expect(await ana.api.sharing.updateRole(p.id, bo.id, 'editor')).toMatchObject({ userId: bo.id, role: 'editor', pending: false })
      expect((await bo.api.projects.get(p.id)).role).toBe('editor')
      await rejectsWith(ana.api.sharing.updateRole(p.id, MISSING_ID, 'viewer'), 'not_found')

      await ana.api.sharing.removeMember(p.id, bo.id)
      await rejectsWith(bo.api.projects.get(p.id), 'not_found')
      expect((await ana.api.sharing.listMembers(p.id)).map((x) => x.userId)).toEqual([ana.id])

      // A member can leave on their own.
      await join(ana, cy, p.id, 'viewer')
      await cy.api.sharing.removeMember(p.id, cy.id)
      await rejectsWith(cy.api.projects.get(p.id), 'not_found')
    })

    test('sharing: only the owner manages members; the owner stays', async (h) => {
      const ana = await h.user('ana')
      const ed = await h.user('ed')
      const vic = await h.user('vic')
      const { project: p } = await project(ana)
      await join(ana, ed, p.id, 'editor')
      await join(ana, vic, p.id, 'viewer')
      expect((await vic.api.sharing.listMembers(p.id)).length).toBe(3) // members can see who else is in
      await rejectsWith(ed.api.sharing.invite(p.id, h.emailOf('x'), 'viewer'), 'forbidden')
      await rejectsWith(ed.api.sharing.createInviteLink(p.id, 'viewer'), 'forbidden')
      await rejectsWith(ed.api.sharing.updateRole(p.id, vic.id, 'editor'), 'forbidden')
      await rejectsWith(ed.api.sharing.removeMember(p.id, vic.id), 'forbidden')
      // The owner can't be demoted or removed, and nobody is promoted to owner here.
      await rejection(ana.api.sharing.updateRole(p.id, ana.id, 'viewer')).then((e) => expect(isApiError(e) && ['invalid_input', 'forbidden'].includes(e.code)).toBe(true))
      await rejection(ana.api.sharing.updateRole(p.id, ed.id, 'owner')).then((e) => expect(isApiError(e) && ['invalid_input', 'forbidden'].includes(e.code)).toBe(true))
      await rejection(ana.api.sharing.removeMember(p.id, ana.id)).then((e) => expect(isApiError(e) && ['invalid_input', 'forbidden'].includes(e.code)).toBe(true))
      expect((await ana.api.projects.get(p.id)).role).toBe('owner')
    })

    // ---------------------------------------------------------- files
    test('files: upload and get a file', async (h) => {
      const ana = await h.user('ana')
      const { project: p } = await project(ana)
      const progress: number[] = []
      const file = new File(['# Notes\nattention is all you need\n'], 'notes.txt', { type: 'text/plain' })
      const ref = await ana.api.files.upload(p.id, file, (f) => progress.push(f))
      expect(ref).toMatchObject({ projectId: p.id, name: 'notes.txt', mimeType: 'text/plain', sizeBytes: file.size, status: 'ready' })
      expect(typeof ref.url).toBe('string')
      expect(progress[progress.length - 1]).toBe(1)
      const got = await ana.api.files.get(ref.id)
      expect({ ...got, url: '' }).toEqual({ ...ref, url: '' })
      await rejectsWith(ana.api.files.get(MISSING_ID), 'not_found')
    })

    test('files: access follows the project role', async (h) => {
      const ana = await h.user('ana')
      const vic = await h.user('vic')
      const stranger = await h.user('stranger')
      const { project: p } = await project(ana)
      await join(ana, vic, p.id, 'viewer')
      const ref = await ana.api.files.upload(p.id, new File(['hello'], 'a.txt', { type: 'text/plain' }))
      expect((await vic.api.files.get(ref.id)).id).toBe(ref.id)
      await rejectsWith(vic.api.files.upload(p.id, new File(['x'], 'b.txt', { type: 'text/plain' })), 'forbidden')
      await rejectsWith(stranger.api.files.get(ref.id), 'not_found')
      await rejectsWith(stranger.api.files.upload(p.id, new File(['x'], 'b.txt', { type: 'text/plain' })), 'not_found')
    })

    // ---------------------------------------------------------- ai
    // The success path needs a real finished job (the server only takes the caller's own `done`
    // job), so it belongs with the ai.run cases once /ai is mounted (#99).
    test('ai: reportOutcome rejects an invalid outcome with invalid_input', async (h) => {
      const ana = await h.user('ana')
      await rejectsWith(ana.api.ai.reportOutcome(uid(), { decision: 'accepted_partial', proposedNodes: 2, acceptedNodes: 3 }), 'invalid_input')
    })

    test('ai: reportOutcome on an unknown job is not_found', async (h) => {
      const ana = await h.user('ana')
      await rejectsWith(ana.api.ai.reportOutcome(MISSING_ID, { decision: 'accepted_partial', proposedNodes: 5, acceptedNodes: 3 }), 'not_found')
    })

    // ---------------------------------------------------------- status & errors
    test('status: writes go saving → saved; refused writes do not flip it to error', async (h) => {
      const ana = await h.user('ana')
      const { project: p } = await project(ana)
      const seen: SaveStatus[] = []
      const off = ana.api.status.subscribe((s) => seen.push(s))
      expect(ana.api.status.get()).toBe('saved')
      // The mock finishes a write synchronously, so 'saving' is only observable through subscribe.
      await ana.api.projects.update(p.id, { name: 'Saving' })
      expect(ana.api.status.get()).toBe('saved')
      expect(seen).toEqual(['saving', 'saved'])
      await ana.api.projects.get(p.id) // reads don't touch it
      expect(seen).toEqual(['saving', 'saved'])
      await rejectsWith(ana.api.projects.update(p.id, { name: '' }), 'invalid_input')
      expect(ana.api.status.get()).toBe('saved')
      off()
      await ana.api.projects.update(p.id, { name: 'Unsubscribed' })
      expect(seen).toEqual(['saving', 'saved', 'saving', 'saved'])
    })

    test('errors: every rejection is an ApiError', async (h) => {
      const ana = await h.user('ana')
      const { project: p, board } = await project(ana)
      const errors = await Promise.all([
        rejection(ana.api.projects.get(MISSING_ID)),
        rejection(ana.api.projects.update(p.id, { name: '' })),
        rejection(ana.api.boards.submitOps(batch(board.id, 0, [{ op: 'delete_node', id: uid() }]))),
      ])
      for (const e of errors) {
        expect(isApiError(e)).toBe(true)
        const err = e as { message: unknown; retryable: unknown; code: unknown }
        expect(typeof err.message).toBe('string')
        expect(typeof err.retryable).toBe('boolean')
      }
      expect(errors.map((e) => (e as { code: string }).code)).toEqual(['not_found', 'invalid_input', 'invalid_batch'])
    })
  })
}

// ---------------------------------------------------------------- small utilities

/** Matches any string inside toEqual/toMatchObject-free comparisons: we check member names by type below. */
const anyString = { asymmetricMatch: (v: unknown) => typeof v === 'string', toString: () => 'any string' } as unknown as string

/** Projects compared across calls: `updatedAt` may be re-rendered with different precision. */
function normalize<T extends { updatedAt: string }>(p: T): T {
  return { ...p, updatedAt: new Date(p.updatedAt).toISOString() }
}

const tick = () => new Promise((r) => setTimeout(r, 5))
