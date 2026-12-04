/**
 * Mock implementation of the C-2 `KanvasApi` (A0.7): in memory, persisted to
 * localStorage, no backend. It enforces the same rules the real server will
 * (login required, roles, op validation, idempotent batches, error codes) so
 * screens built on it behave the same later.
 *
 * Single session per storage: signing in as someone else replaces the session.
 * That is how you try roles locally: invite an email, sign out, sign in as it.
 */
import type {
  ApiError, ApiErrorCode, Board, BoardWithContent, CreateFolderInput, CreateProjectInput, FileRef, Folder, InviteLink,
  KanvasApi, Member, Project, ProjectQuery, Role, SaveStatus, Session, SubmitOpsResult, UpdateFolderInput,
  UpdateProjectInput, User, Workspace,
} from '../shared/api'
import type { AiJobOutcome, AiJobRequest, AiStreamEvent, AssistantMessage, AssistantRequest } from '../shared/ai'
import { checkBatch, type OpBatch } from '../shared/ops'
import { sampleBoard } from '../shared/fixtures/sampleBoard'
import type { BoardSnapshot, Id, IsoDate, MasteryStatus } from '../shared/types'
import { mockSearch, mockTestKey, runMockAi, runMockAssistant, type MockAiDeps, type MockConversations } from './mockAi'
import { memoryStorage, type KeyValueStorage } from './storage'

const STORAGE_KEY = 'kanvas.mock.v1'
const SESSION_MS = 30 * 24 * 3600 * 1000
const INVITE_MS = 7 * 24 * 3600 * 1000
const MAX_FILE_BYTES = 50 * 1024 * 1024
const ROLE_RANK: Record<Role, number> = { viewer: 0, commenter: 1, editor: 2, owner: 3 }
const MASTERY: readonly MasteryStatus[] = ['new', 'learning', 'mastered', 'review']

export interface MockApiOptions {
  /** Where state is kept. Default: memory (use `browserStorage()` for localStorage). */
  storage?: KeyValueStorage
  /** Artificial delay per call, so loading and saving states are visible. Default 0. */
  latencyMs?: number
  /** Give each new user a "Welcome" project built from the sample board. Default false. */
  seedDemo?: boolean
  now?: () => number
}

/** Test and dev switches, only on the mock. */
export interface MockApiControls {
  /** Every call rejects with 'offline' (retryable) and `status` reads 'offline'. */
  setOffline(offline: boolean): void
  /** The next write rejects with 'internal', and `status` reads 'error' until a write succeeds. */
  failNextWrite(): void
  /** Wipe all data and the session. */
  reset(): void
}

export type MockApi = KanvasApi & { mock: MockApiControls }

// ---------------------------------------------------------------- stored shapes

interface StoredMember { userId: Id; email: string; name: string; avatarUrl?: string; role: Role; pending: boolean }
type StoredProject = Omit<Project, 'members' | 'role' | 'progress'>
interface StoredBoard extends Board { snapshot: BoardSnapshot; applied: Record<Id, { sig: string; version: number }> }
interface StoredFolder extends Folder { workspaceId: Id }

interface MockState {
  v: 1
  users: Record<Id, User>
  session: { userId: Id; expiresAt: IsoDate } | null
  workspaces: { id: Id; name: string; ownerId: Id }[]
  folders: StoredFolder[]
  projects: StoredProject[]
  members: Record<Id, StoredMember[]>
  boards: Record<Id, StoredBoard>
  /** key: `${userId}:${boardId}` */
  progress: Record<string, Record<Id, MasteryStatus>>
  files: FileRef[]
  invites: Record<string, { projectId: Id; role: Role; expiresAt: IsoDate }>
  outcomes: { jobId: Id; userId: Id; outcome: AiJobOutcome }[]
  /** Assistant conversations (U11). Absent in state saved before them. */
  conversations?: Record<Id, { userId: Id; boardId: Id; messages: AssistantMessage[] }>
}

const emptyState = (): MockState => ({
  v: 1, users: {}, session: null, workspaces: [], folders: [], projects: [], members: {}, boards: {},
  progress: {}, files: [], invites: {}, outcomes: [],
})

// ---------------------------------------------------------------- helpers

const RETRYABLE: ApiErrorCode[] = ['conflict', 'rate_limited', 'offline', 'internal']

function apiError(code: ApiErrorCode, message: string, extra: Partial<ApiError> = {}): ApiError {
  return { kind: 'api_error', code, message, retryable: RETRYABLE.includes(code), ...extra }
}

const clone = <T>(v: T): T => structuredClone(v)

function newId(prefix: string): Id {
  const uuid = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}_${uuid}`
}

const userIdFor = (email: string): Id => `user_${email.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')}`
const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)

function cleanName(name: unknown, what: string): string {
  const n = typeof name === 'string' ? name.trim() : ''
  if (!n) throw apiError('invalid_input', `${what} name can't be empty`)
  if (n.length > 100) throw apiError('invalid_input', `${what} name is too long (max 100)`)
  return n
}

/** `YYYY-MM-DD` calendar day (C-2 `CalendarDate`); null and undefined pass (clear / unchanged). */
function checkDate(d: string | null | undefined, what: string) {
  if (d === undefined || d === null) return
  const m = typeof d === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(d) : null
  const ok = m && (() => {
    const [y, mo, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
    const dt = new Date(Date.UTC(y, mo - 1, day))
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === day
  })()
  if (!ok) throw apiError('invalid_input', `${what} must be a date like 2026-12-10`)
}

// ---------------------------------------------------------------- the mock

export function createMockApi(opts: MockApiOptions = {}): MockApi {
  const storage = opts.storage ?? memoryStorage()
  const latencyMs = opts.latencyMs ?? 0
  const nowMs = opts.now ?? Date.now
  const nowIso = () => new Date(nowMs()).toISOString()

  let db = load()
  function load(): MockState {
    try {
      const raw = storage.getItem(STORAGE_KEY)
      const parsed = raw ? (JSON.parse(raw) as MockState) : null
      return parsed && parsed.v === 1 ? parsed : emptyState()
    } catch {
      return emptyState()
    }
  }
  function persist() {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(db))
    } catch {
      throw apiError('internal', 'Could not save to local storage (full or blocked)')
    }
  }

  // ---- save status
  let pendingWrites = 0
  let offline = false
  let failed = false
  let failNext = false
  let status: SaveStatus = 'saved'
  const statusListeners = new Set<(s: SaveStatus) => void>()
  function refreshStatus() {
    const next: SaveStatus = offline ? 'offline' : pendingWrites > 0 ? 'saving' : failed ? 'error' : 'saved'
    if (next === status) return
    status = next
    statusListeners.forEach((cb) => cb(next))
  }

  // ---- session
  const sessionListeners = new Set<(s: Session | null) => void>()
  const sessionOf = (): Session | null => (db.session && db.users[db.session.userId] ? { user: clone(db.users[db.session.userId]), expiresAt: db.session.expiresAt } : null)
  function notifySession() {
    const s = sessionOf()
    sessionListeners.forEach((cb) => cb(s))
  }
  function currentUser(): User {
    if (db.session && Date.parse(db.session.expiresAt) <= nowMs()) {
      db.session = null
      persist()
      notifySession()
    }
    const s = sessionOf()
    if (!s) throw apiError('unauthorized', 'Please sign in')
    return s.user
  }

  /** Runs one call: delay, offline handling, rollback on failure, persistence, save status. */
  async function run<T>(kind: 'read' | 'write' | 'auth', fn: () => T): Promise<T> {
    if (latencyMs) await new Promise((r) => setTimeout(r, latencyMs))
    if (offline) throw apiError('offline', 'You are offline')
    if (kind !== 'write') return fn()
    pendingWrites++
    refreshStatus()
    const backup = clone(db)
    try {
      if (failNext) {
        failNext = false
        throw apiError('internal', 'Simulated server error')
      }
      const out = fn()
      persist()
      failed = false
      return out
    } catch (e) {
      db = backup
      if (typeof e === 'object' && e && (e as ApiError).code === 'internal') failed = true
      throw e
    } finally {
      pendingWrites--
      refreshStatus()
    }
  }
  // Auth changes touch the same stored state; they persist but don't drive the save indicator.
  const runAuth = <T>(fn: () => T) =>
    run('auth', () => {
      const backup = clone(db)
      try {
        const out = fn()
        persist()
        return out
      } catch (e) {
        db = backup
        throw e
      }
    })

  // ---- access
  function roleOf(projectId: Id, userId: Id): Role | null {
    return db.members[projectId]?.find((m) => m.userId === userId && !m.pending)?.role ?? null
  }
  /** Not a member reads as not_found, so ids don't leak. */
  function access(projectId: Id, min: Role): { project: StoredProject; user: User; role: Role } {
    const user = currentUser()
    const project = db.projects.find((p) => p.id === projectId)
    const role = project ? roleOf(projectId, user.id) : null
    if (!project || !role) throw apiError('not_found', 'Project not found')
    if (ROLE_RANK[role] < ROLE_RANK[min]) throw apiError('forbidden', `This needs the ${min} role`)
    return { project, user, role }
  }
  function boardAccess(boardId: Id, min: Role) {
    const board = db.boards[boardId]
    if (!board) {
      currentUser()
      throw apiError('not_found', 'Board not found')
    }
    return { board, ...access(board.projectId, min) }
  }
  function ownedWorkspace(workspaceId: Id): User {
    const user = currentUser()
    const w = db.workspaces.find((k) => k.id === workspaceId)
    if (!w) throw apiError('not_found', 'Workspace not found')
    if (w.ownerId !== user.id) throw apiError('forbidden', 'Not your workspace')
    return user
  }

  // ---- projections
  function progressOf(p: StoredProject, userId: Id): number {
    let total = 0
    let done = 0
    for (const b of Object.values(db.boards).filter((k) => k.projectId === p.id)) {
      const mine = db.progress[`${userId}:${b.id}`] ?? {}
      for (const n of b.snapshot.nodes) {
        if (p.type === 'study' ? n.kind === 'concept' : n.kind === 'task' || n.kind === 'milestone') {
          total++
          if (p.type === 'study' ? mine[n.id] === 'mastered' : n.fields?.taskStatus === 'done') done++
        }
      }
    }
    return total ? done / total : 0
  }
  function toProject(p: StoredProject, userId: Id): Project {
    return {
      ...clone(p),
      progress: progressOf(p, userId),
      role: roleOf(p.id, userId) ?? 'viewer',
      members: (db.members[p.id] ?? []).filter((m) => !m.pending).map((m) => ({ userId: m.userId, name: m.name, ...(m.avatarUrl ? { avatarUrl: m.avatarUrl } : {}) })),
    }
  }
  const toBoard = (b: StoredBoard): Board => ({ id: b.id, projectId: b.projectId, name: b.name, version: b.version, updatedAt: b.updatedAt })
  const toMember = (m: StoredMember): Member => clone(m)

  function createBoard(projectId: Id, name: string, snapshot: BoardSnapshot = { clusters: [], nodes: [], edges: [] }): StoredBoard {
    const b: StoredBoard = { id: newId('board'), projectId, name, version: 0, updatedAt: nowIso(), snapshot: clone(snapshot), applied: {} }
    db.boards[b.id] = b
    return b
  }
  function createProject(user: User, input: CreateProjectInput, snapshot?: BoardSnapshot): StoredProject {
    if (input.type !== 'study' && input.type !== 'project') throw apiError('invalid_input', 'type must be study or project')
    const name = cleanName(input.name, 'Project')
    checkDate(input.examDate, 'examDate')
    checkDate(input.deadline, 'deadline')
    if (input.folderId !== null) folderIn(input.folderId, input.workspaceId)
    const p: StoredProject = {
      id: newId('proj'), workspaceId: input.workspaceId, folderId: input.folderId, name, type: input.type,
      ...(input.examDate ? { examDate: input.examDate } : {}), ...(input.deadline ? { deadline: input.deadline } : {}),
      pinned: false, updatedAt: nowIso(),
    }
    db.projects.push(p)
    db.members[p.id] = [{ userId: user.id, email: user.email, name: user.name, role: 'owner', pending: false }]
    createBoard(p.id, 'Main', snapshot)
    return p
  }
  function folderIn(id: Id, workspaceId: Id): StoredFolder {
    const f = db.folders.find((k) => k.id === id && k.workspaceId === workspaceId)
    if (!f) throw apiError('not_found', 'Folder not found')
    return f
  }

  // ---- sign-in
  function startSession(email: string, name?: string) {
    const id = userIdFor(email)
    const user: User = { id, email: email.trim().toLowerCase(), name: name ?? email.split('@')[0] }
    db.users[id] = { ...db.users[id], ...user }
    if (!db.workspaces.some((w) => w.ownerId === id)) {
      const workspaceId = newId('ws')
      db.workspaces.push({ id: workspaceId, name: 'Personal', ownerId: id })
      if (opts.seedDemo) {
        createProject(db.users[id], { workspaceId, folderId: null, name: 'Welcome to Kanvas', type: 'study' }, sampleBoard)
      }
    }
    for (const list of Object.values(db.members)) for (const m of list) if (m.pending && m.userId === id) { m.pending = false; m.name = db.users[id].name }
    db.session = { userId: id, expiresAt: new Date(nowMs() + SESSION_MS).toISOString() }
    notifySession()
  }

  // ---- folders: archive/trash cascade to sub-folders and their projects; restore undoes the same stamp
  function subtree(rootId: Id): { folders: StoredFolder[]; projects: StoredProject[] } {
    const ids = new Set([rootId])
    for (let grew = true; grew; ) {
      grew = false
      for (const f of db.folders) if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) { ids.add(f.id); grew = true }
    }
    return { folders: db.folders.filter((f) => ids.has(f.id)), projects: db.projects.filter((p) => p.folderId && ids.has(p.folderId)) }
  }
  function setLifecycle(root: StoredFolder, key: 'archivedAt' | 'trashedAt') {
    const stamp = nowIso()
    const { folders, projects } = subtree(root.id)
    for (const item of [...folders, ...projects]) if (!item[key]) item[key] = stamp
  }
  function restoreFolder(root: StoredFolder) {
    const stamp = root.trashedAt ?? root.archivedAt
    if (!stamp) return
    const { folders, projects } = subtree(root.id)
    for (const item of [...folders, ...projects]) {
      if (item.trashedAt === stamp) delete item.trashedAt
      if (item.archivedAt === stamp) delete item.archivedAt
    }
  }
  const lifecycleMatches = (x: { archivedAt?: string; trashedAt?: string }, include: 'active' | 'archived' | 'trashed' = 'active') =>
    include === 'trashed' ? !!x.trashedAt : include === 'archived' ? !!x.archivedAt && !x.trashedAt : !x.archivedAt && !x.trashedAt

  // ================================================================ the API
  const aiDeps: MockAiDeps = {
    board: (boardId) => {
      if (offline) throw apiError('offline', 'You are offline')
      const { board } = boardAccess(boardId, 'editor')
      return { snapshot: clone(board.snapshot), version: board.version }
    },
    newId,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: nowIso,
  }
  // Written as the assistant streams, outside `run`, so they never drive the save indicator.
  const conversations: MockConversations = {
    open(boardId, conversationId) {
      const user = currentUser()
      const all = (db.conversations ??= {})
      const known = conversationId ? all[conversationId] : undefined
      if (conversationId && known && known.userId === user.id && known.boardId === boardId) return conversationId
      const id = newId('conv')
      all[id] = { userId: user.id, boardId, messages: [] }
      persist()
      return id
    },
    append(conversationId, message) {
      const c = db.conversations?.[conversationId]
      if (!c) return
      c.messages = [...c.messages.slice(-199), clone(message)]
      persist()
    },
  }

  const api: KanvasApi = {
    auth: {
      getSession: () => runAuth(() => {
        try { currentUser() } catch { /* expired or signed out */ }
        return sessionOf()
      }),
      signInWithEmail: (email) => runAuth(() => {
        if (typeof email !== 'string' || !isEmail(email.trim())) throw apiError('invalid_input', 'Enter a valid email address')
        // The real flow emails a magic link; the mock signs you in straight away.
        startSession(email)
      }),
      signInWithGoogle: () => runAuth(() => startSession('demo@kanvas.test', 'Demo User')),
      signOut: () => runAuth(() => {
        if (db.session) { db.session = null; notifySession() }
      }),
      /** Fires on later changes only, not once on subscribe: call getSession() for the first value. */
      onSessionChange(cb) {
        sessionListeners.add(cb)
        return () => void sessionListeners.delete(cb)
      },
    },

    workspaces: {
      list: () => run('read', () => {
        const user = currentUser()
        const mine = db.workspaces.filter((w) => w.ownerId === user.id).map((w): Workspace => ({ id: w.id, name: w.name, role: 'owner' }))
        const shared = new Map<Id, Workspace>()
        for (const p of db.projects) {
          const role = roleOf(p.id, user.id)
          const w = db.workspaces.find((k) => k.id === p.workspaceId)
          if (role && w && w.ownerId !== user.id && (!shared.has(w.id) || ROLE_RANK[role] > ROLE_RANK[shared.get(w.id)!.role])) shared.set(w.id, { id: w.id, name: w.name, role })
        }
        return [...mine, ...shared.values()]
      }),
    },

    folders: {
      list: (workspaceId, include) => run('read', () => {
        const user = currentUser()
        const w = db.workspaces.find((k) => k.id === workspaceId)
        if (!w) throw apiError('not_found', 'Workspace not found')
        if (w.ownerId !== user.id) return []
        return clone(db.folders.filter((f) => f.workspaceId === workspaceId && lifecycleMatches(f, include)).sort((a, b) => a.order - b.order))
      }),
      create: (input: CreateFolderInput) => run('write', () => {
        ownedWorkspace(input.workspaceId)
        const name = cleanName(input.name, 'Folder')
        if (input.parentId !== null) folderIn(input.parentId, input.workspaceId)
        const siblings = db.folders.filter((f) => f.workspaceId === input.workspaceId && f.parentId === input.parentId)
        const f: StoredFolder = { id: newId('folder'), workspaceId: input.workspaceId, parentId: input.parentId, name, order: Math.max(-1, ...siblings.map((s) => s.order)) + 1 }
        db.folders.push(f)
        return clone(f)
      }),
      update: (id, patch: UpdateFolderInput) => run('write', () => {
        const f = db.folders.find((k) => k.id === id)
        if (!f) { currentUser(); throw apiError('not_found', 'Folder not found') }
        ownedWorkspace(f.workspaceId)
        if (patch.name !== undefined) f.name = cleanName(patch.name, 'Folder')
        if (patch.order !== undefined) {
          if (!Number.isFinite(patch.order)) throw apiError('invalid_input', 'order must be a number')
          f.order = patch.order
        }
        if (patch.parentId !== undefined) {
          if (patch.parentId !== null) {
            folderIn(patch.parentId, f.workspaceId)
            if (subtree(f.id).folders.some((d) => d.id === patch.parentId)) throw apiError('invalid_input', "A folder can't move into itself")
          }
          f.parentId = patch.parentId
        }
        return clone(f)
      }),
      archive: (id) => run('write', () => {
        const f = db.folders.find((k) => k.id === id)
        if (!f) { currentUser(); throw apiError('not_found', 'Folder not found') }
        ownedWorkspace(f.workspaceId)
        setLifecycle(f, 'archivedAt')
      }),
      trash: (id) => run('write', () => {
        const f = db.folders.find((k) => k.id === id)
        if (!f) { currentUser(); throw apiError('not_found', 'Folder not found') }
        ownedWorkspace(f.workspaceId)
        setLifecycle(f, 'trashedAt')
      }),
      restore: (id) => run('write', () => {
        const f = db.folders.find((k) => k.id === id)
        if (!f) { currentUser(); throw apiError('not_found', 'Folder not found') }
        ownedWorkspace(f.workspaceId)
        restoreFolder(f)
      }),
    },

    projects: {
      list: (workspaceId, query: ProjectQuery = {}) => run('read', () => {
        const user = currentUser()
        let out = db.projects.filter((p) => p.workspaceId === workspaceId && roleOf(p.id, user.id) && lifecycleMatches(p, query.include))
        if (query.folderId !== undefined) out = out.filter((p) => p.folderId === query.folderId)
        if (query.pinned !== undefined) out = out.filter((p) => p.pinned === query.pinned)
        out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        if (query.limit !== undefined) out = out.slice(0, Math.max(0, query.limit))
        return out.map((p) => toProject(p, user.id))
      }),
      get: (id) => run('read', () => {
        const { project, user } = access(id, 'viewer')
        return toProject(project, user.id)
      }),
      create: (input: CreateProjectInput) => run('write', () => {
        const user = ownedWorkspace(input.workspaceId)
        return toProject(createProject(user, input), user.id)
      }),
      update: (id, patch: UpdateProjectInput) => run('write', () => {
        const { project, user } = access(id, 'editor')
        if (patch.name !== undefined) project.name = cleanName(patch.name, 'Project')
        checkDate(patch.examDate, 'examDate')
        checkDate(patch.deadline, 'deadline')
        if (patch.examDate === null) delete project.examDate
        else if (patch.examDate !== undefined) project.examDate = patch.examDate
        if (patch.deadline === null) delete project.deadline
        else if (patch.deadline !== undefined) project.deadline = patch.deadline
        if (patch.pinned !== undefined) project.pinned = !!patch.pinned
        if (patch.folderId !== undefined) {
          if (patch.folderId !== null) folderIn(patch.folderId, project.workspaceId)
          project.folderId = patch.folderId
        }
        project.updatedAt = nowIso()
        return toProject(project, user.id)
      }),
      archive: (id) => run('write', () => {
        const { project } = access(id, 'owner')
        project.archivedAt ??= nowIso()
      }),
      trash: (id) => run('write', () => {
        const { project } = access(id, 'owner')
        project.trashedAt ??= nowIso()
      }),
      restore: (id) => run('write', () => {
        const { project } = access(id, 'owner')
        delete project.archivedAt
        delete project.trashedAt
      }),
    },

    boards: {
      list: (projectId) => run('read', () => {
        access(projectId, 'viewer')
        return Object.values(db.boards).filter((b) => b.projectId === projectId).map(toBoard)
      }),
      get: (boardId) => run('read', () => {
        const { board, user } = boardAccess(boardId, 'viewer')
        const out: BoardWithContent = { ...toBoard(board), snapshot: clone(board.snapshot), progress: clone(db.progress[`${user.id}:${board.id}`] ?? {}) }
        return out
      }),
      create: (projectId, name) => run('write', () => {
        access(projectId, 'editor')
        return toBoard(createBoard(projectId, cleanName(name, 'Board')))
      }),
      rename: (boardId, name) => run('write', () => {
        const { board } = boardAccess(boardId, 'editor')
        board.name = cleanName(name, 'Board')
        board.updatedAt = nowIso()
        return toBoard(board)
      }),
      submitOps: (batch: OpBatch) => run('write', (): SubmitOpsResult => {
        if (typeof batch !== 'object' || batch === null || typeof batch.batchId !== 'string' || !batch.batchId) throw apiError('invalid_input', 'batch needs a batchId')
        const { board, project } = boardAccess(batch.boardId, 'editor')
        if (batch.state !== 'applied') throw apiError('invalid_input', "Only batches in state 'applied' are persisted")
        if (!Number.isInteger(batch.baseVersion) || batch.baseVersion < 0 || batch.baseVersion > board.version) throw apiError('invalid_input', 'baseVersion is not a version of this board')

        const sig = JSON.stringify(batch.ops)
        const seen = board.applied[batch.batchId]
        if (seen) {
          if (seen.sig !== sig) throw apiError('invalid_input', 'This batchId was already used for different ops')
          return { version: seen.version, duplicate: true }
        }
        const checked = checkBatch(board.snapshot, batch)
        if (!checked.ok) {
          const boardMoved = batch.baseVersion < board.version && checked.errors.every((e) => e.code === 'missing_node' || e.code === 'missing_cluster' || e.code === 'missing_edge' || e.code === 'duplicate_id' || e.code === 'cycle')
          throw boardMoved
            ? apiError('conflict', 'The board changed since this batch was made. Refetch and retry.', { batchErrors: checked.errors })
            : apiError('invalid_batch', checked.errors[0]?.message ?? 'Invalid batch', { batchErrors: checked.errors })
        }
        board.snapshot = checked.result
        board.version += 1
        board.updatedAt = nowIso()
        board.applied[batch.batchId] = { sig, version: board.version }
        project.updatedAt = board.updatedAt
        return { version: board.version, duplicate: false }
      }),
      setProgress: (boardId, nodeId, status) => run('write', () => {
        const { board, user } = boardAccess(boardId, 'viewer')
        if (!MASTERY.includes(status)) throw apiError('invalid_input', 'Unknown mastery status')
        if (!board.snapshot.nodes.some((n) => n.id === nodeId)) throw apiError('not_found', 'Node not found')
        const key = `${user.id}:${board.id}`
        db.progress[key] = { ...db.progress[key], [nodeId]: status }
      }),
    },

    sharing: {
      listMembers: (projectId) => run('read', () => {
        access(projectId, 'viewer')
        return (db.members[projectId] ?? []).map(toMember)
      }),
      invite: (projectId, email, role) => run('write', () => {
        access(projectId, 'owner')
        if (typeof email !== 'string' || !isEmail(email.trim())) throw apiError('invalid_input', 'Enter a valid email address')
        if (!(role in ROLE_RANK) || role === ('owner' as Role)) throw apiError('invalid_input', 'Pick viewer, commenter or editor')
        const clean = email.trim().toLowerCase()
        const userId = userIdFor(clean)
        const list = (db.members[projectId] ??= [])
        if (list.some((m) => m.userId === userId)) throw apiError('conflict', 'Already invited or a member', { retryable: false })
        const known = db.users[userId]
        const m: StoredMember = { userId, email: clean, name: known?.name ?? clean.split('@')[0], role, pending: true }
        list.push(m)
        return toMember(m)
      }),
      createInviteLink: (projectId, role): Promise<InviteLink> => run('write', () => {
        access(projectId, 'owner')
        if (!(role in ROLE_RANK) || role === ('owner' as Role)) throw apiError('invalid_input', 'Pick viewer, commenter or editor')
        const token = newId('inv').replace(/-/g, '')
        const expiresAt = new Date(nowMs() + INVITE_MS).toISOString()
        db.invites[token] = { projectId, role, expiresAt }
        return { url: `${globalThis.location?.origin ?? 'https://kanvas.local'}/invite/${token}`, role, expiresAt }
      }),
      acceptInvite: (token) => run('write', () => {
        const user = currentUser()
        const inv = db.invites[token]
        if (!inv || Date.parse(inv.expiresAt) <= nowMs()) throw apiError('not_found', 'This invite link is invalid or expired')
        const project = db.projects.find((p) => p.id === inv.projectId)
        if (!project) throw apiError('not_found', 'Project not found')
        const list = (db.members[project.id] ??= [])
        const mine = list.find((m) => m.userId === user.id)
        if (!mine) list.push({ userId: user.id, email: user.email, name: user.name, role: inv.role, pending: false })
        else if (mine.pending) { mine.pending = false; mine.role = inv.role } // an email invite you're accepting by link
        return toProject(project, user.id)
      }),
      updateRole: (projectId, userId, role) => run('write', () => {
        access(projectId, 'owner')
        const m = db.members[projectId]?.find((k) => k.userId === userId)
        if (!m) throw apiError('not_found', 'Member not found')
        if (m.role === 'owner' || role === 'owner' || !(role in ROLE_RANK)) throw apiError('invalid_input', "Ownership can't be changed here")
        m.role = role
        return toMember(m)
      }),
      removeMember: (projectId, userId) => run('write', () => {
        const { user, role } = access(projectId, 'viewer')
        const list = db.members[projectId] ?? []
        const m = list.find((k) => k.userId === userId)
        if (!m) throw apiError('not_found', 'Member not found')
        if (m.role === 'owner') throw apiError('invalid_input', "The owner can't be removed")
        if (role !== 'owner' && userId !== user.id) throw apiError('forbidden', 'Only the owner can remove other members')
        db.members[projectId] = list.filter((k) => k !== m)
      }),
    },

    files: {
      upload: (projectId, file, onProgress) => run('write', () => {
        const { project } = access(projectId, 'editor')
        if (!file || typeof file.name !== 'string' || !file.name) throw apiError('invalid_input', 'file needs a name')
        if (file.size > MAX_FILE_BYTES) throw apiError('invalid_input', 'File is larger than 50 MB')
        const id = newId('file')
        const ref: FileRef = { id, projectId: project.id, name: file.name, mimeType: file.type || 'application/octet-stream', sizeBytes: file.size, status: 'ready', url: `mock-file://${id}/${encodeURIComponent(file.name)}` }
        db.files.push(ref)
        onProgress?.(1)
        return clone(ref)
      }),
      get: (fileId) => run('read', () => {
        const f = db.files.find((k) => k.id === fileId)
        if (!f) { currentUser(); throw apiError('not_found', 'File not found') }
        access(f.projectId, 'viewer')
        return clone(f)
      }),
    },

    ai: {
      run(request: AiJobRequest, signal?: AbortSignal): AsyncIterable<AiStreamEvent> {
        return runMockAi(request, signal, aiDeps)
      },
      assistant(request: AssistantRequest, signal?: AbortSignal): AsyncIterable<AiStreamEvent> {
        return runMockAssistant(request, signal, { ...aiDeps, conversations })
      },
      history: (boardId, conversationId) => run('read', () => {
        const user = currentUser()
        boardAccess(boardId, 'viewer')
        const c = db.conversations?.[conversationId]
        if (!c || c.userId !== user.id || c.boardId !== boardId) throw apiError('not_found', 'Conversation not found')
        return { conversationId, messages: clone(c.messages.slice(-50)) }
      }),
      search: (request) => run('read', () => {
        currentUser()
        const snapshot = request.boardId ? clone(boardAccess(request.boardId, 'viewer').board.snapshot) : null
        return mockSearch(request, snapshot)
      }),
      reportOutcome: (jobId, outcome) => run('write', () => {
        const user = currentUser()
        const ok = ['accepted_all', 'accepted_partial', 'rejected'].includes(outcome?.decision) && Number.isInteger(outcome.proposedNodes) && Number.isInteger(outcome.acceptedNodes) && outcome.proposedNodes >= 0 && outcome.acceptedNodes >= 0 && outcome.acceptedNodes <= outcome.proposedNodes
        if (!ok) throw apiError('invalid_input', 'Invalid outcome')
        db.outcomes = [...db.outcomes.slice(-199), { jobId, userId: user.id, outcome: clone(outcome) }]
      }),
      testKey: (request) => run('read', () => {
        currentUser()
        return mockTestKey(request)
      }),
    },

    status: {
      get: () => status,
      subscribe(cb) {
        statusListeners.add(cb)
        return () => void statusListeners.delete(cb)
      },
    },
  }

  const mock: MockApiControls = {
    setOffline(v) { offline = v; refreshStatus() },
    failNextWrite() { failNext = true },
    reset() {
      db = emptyState()
      storage.removeItem(STORAGE_KEY)
      failed = false
      failNext = false
      notifySession()
      refreshStatus()
    },
  }
  return Object.assign(api, { mock }) as MockApi
}
