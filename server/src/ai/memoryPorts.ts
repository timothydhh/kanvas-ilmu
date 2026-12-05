import { randomUUID } from 'node:crypto'
import type { AiJobOutcome } from '../../../src/shared/ai'
import type { BoardSnapshot, Id, MasteryStatus } from '../../../src/shared/types'
import { HttpError } from '../errors'
import {
  AI_TABLE_LIMITS,
  type AiConversation,
  type AiFile,
  type AiJobFinish,
  type AiJobStart,
  type AiJobStatus,
  type AiMessage,
  type AiPorts,
  type AiTask,
  type BoardsPort,
  type ChunksPort,
  type ConversationsPort,
  type FileChunk,
  type FileChunks,
  type FilesPort,
  type JobsPort,
  type KeysPort,
  type OutlineCachePort,
  type OutlineKey,
  type Provider,
  type QueuePort,
} from './ports'

/** Same roles as `project_members.role` in the schema. */
export type MemberRole = 'owner' | 'editor' | 'commenter' | 'viewer'

export type FileStatus = 'uploading' | 'processing' | 'ready' | 'failed'

export interface MemoryJob extends AiJobStart {
  id: Id
  userId: Id
  status: AiJobStatus
  result: AiJobFinish | null
  outcome: AiJobOutcome | null
}

export interface MemoryTask extends AiTask {
  id: Id
  userId: Id
}

interface MemoryBoard {
  id: Id
  projectId: Id
  version: number
  snapshot: BoardSnapshot
}

interface MemoryFile extends AiFile {
  status: FileStatus
  readers: Set<Id>
}

interface MemoryConversation extends AiConversation {
  userId: Id
  messages: AiMessage[]
}

const READ_ONLY_ROLES = new Set<MemberRole>(['viewer', 'commenter'])

// The form Postgres prints a uuid in, so an id round-trips unchanged.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** In-memory C-4 ports for tests and local development. Not for production. */
export class MemoryAiPorts implements AiPorts {
  private readonly projectMembers = new Map<Id, Map<Id, MemberRole>>()
  private readonly boardRows = new Map<Id, MemoryBoard>()
  private readonly fileRows = new Map<Id, MemoryFile>()
  private readonly jobRows = new Map<Id, MemoryJob>()
  private readonly taskRows: MemoryTask[] = []
  private readonly keyRows = new Map<string, string>()
  private readonly conversationRows = new Map<Id, MemoryConversation>()
  private readonly messageIds = new Set<Id>()
  private readonly outlineRows = new Map<string, Record<string, unknown>>()
  private readonly chunkRows = new Map<Id, FileChunks>()
  // Keyed by user and board, as `user_node_progress` is.
  private readonly progressRows = new Map<string, Record<Id, MasteryStatus>>()
  // Keyed by user and project (LX15). No entry: the setting is unknown, as before LX15 exists.
  private readonly trackingRows = new Map<string, boolean>()

  constructor(
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly newId: () => Id = randomUUID,
  ) {}

  /**
   * Test/dev helper: a board and its members' roles. Roles belong to the project, as in the schema,
   * so boards added with the same `projectId` share them. Without one the board gets its own project.
   */
  addBoard(id: Id, init: { members: Record<Id, MemberRole>; projectId?: Id; snapshot?: BoardSnapshot; version?: number }): void {
    const projectId = init.projectId ?? `project-${id}`
    const members = this.projectMembers.get(projectId) ?? new Map<Id, MemberRole>()
    for (const [userId, role] of Object.entries(init.members)) members.set(userId, role)
    this.projectMembers.set(projectId, members)
    this.boardRows.set(id, {
      id,
      projectId,
      version: init.version ?? 0,
      snapshot: structuredClone(init.snapshot ?? { clusters: [], nodes: [], edges: [] }),
    })
  }

  /** Test helper: someone else's edit moved the board on. */
  setBoard(id: Id, snapshot: BoardSnapshot, version: number): void {
    const b = this.boardRows.get(id)
    if (!b) throw new Error(`no board ${id}`)
    b.snapshot = structuredClone(snapshot)
    b.version = version
  }

  /** Test/dev helper: an uploaded file and the users who can read it. */
  addFile(file: { id: Id; name: string; mimeType: string; bytes: Uint8Array; pageCount?: number | null; status?: FileStatus; readers: Id[] }): void {
    this.fileRows.set(file.id, {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      sizeBytes: file.bytes.byteLength,
      pageCount: file.pageCount ?? null,
      bytes: file.bytes.slice(),
      status: file.status ?? 'ready',
      readers: new Set(file.readers),
    })
  }

  /** Test/dev helper: a user's private mastery of a node, as `boards.setProgress` (C-2) stores it. */
  setProgress(boardId: Id, userId: Id, nodeId: Id, status: MasteryStatus): void {
    const key = `${userId}:${boardId}`
    this.progressRows.set(key, { ...this.progressRows.get(key), [nodeId]: status })
  }

  /** Test/dev helper: a user's progress tracking setting on a board's project (LX15). */
  setProgressTracking(boardId: Id, userId: Id, on: boolean): void {
    const b = this.boardRows.get(boardId)
    if (!b) throw new Error(`no board ${boardId}`)
    this.trackingRows.set(`${userId}:${b.projectId}`, on)
  }

  setProviderKey(userId: Id, provider: Provider, key: string): void {
    this.keyRows.set(`${userId}:${provider}`, key)
  }

  /** Test helper: the stored job row. */
  job(id: Id): MemoryJob | null {
    const j = this.jobRows.get(id)
    return j ? structuredClone(j) : null
  }

  /** Test helper: every enqueued task, oldest first. */
  tasks(): MemoryTask[] {
    return structuredClone(this.taskRows)
  }

  readonly boards: BoardsPort = {
    get: async (caller, boardId, options = {}) => {
      const b = this.boardRows.get(boardId)
      const role = b && this.projectMembers.get(b.projectId)?.get(caller.id)
      if (!b || !role) throw new HttpError('not_found', `board ${boardId} not found`)
      if ((options.access ?? 'edit') === 'edit' && READ_ONLY_ROLES.has(role)) {
        throw new HttpError('forbidden', `a ${role} cannot change board ${boardId}`)
      }
      const tracking = this.trackingRows.get(`${caller.id}:${b.projectId}`)
      return {
        id: b.id,
        version: b.version,
        snapshot: structuredClone(b.snapshot),
        // Only the caller's own rows, like `user_node_progress` under RLS.
        progress: { ...this.progressRows.get(`${caller.id}:${b.id}`) },
        ...(tracking === undefined ? {} : { progressTracking: tracking }),
      }
    },
  }

  readonly files: FilesPort = {
    get: async (caller, fileId) => {
      const f = this.fileRows.get(fileId)
      if (!f || !f.readers.has(caller.id)) throw new HttpError('not_found', `file ${fileId} not found`)
      if (f.status !== 'ready') throw new HttpError('conflict', `file ${fileId} is still ${f.status}`)
      const { status: _status, readers: _readers, ...file } = f
      return { ...file, bytes: f.bytes.slice() }
    },
  }

  readonly jobs: JobsPort = {
    start: async (caller, job) => {
      const id = this.newId()
      this.jobRows.set(id, { ...structuredClone(job), id, userId: caller.id, status: 'running', result: null, outcome: null })
      return { id }
    },
    finish: async (jobId, result) => {
      const j = this.jobRows.get(jobId)
      if (!j) throw new HttpError('not_found', `job ${jobId} not found`)
      if (j.status !== 'running') throw new HttpError('conflict', `job ${jobId} already finished`)
      j.status = result.status
      j.result = structuredClone(result)
    },
    recordOutcome: async (caller, jobId, outcome) => {
      const j = this.jobRows.get(jobId)
      if (!j || j.userId !== caller.id) throw new HttpError('not_found', `job ${jobId} not found`)
      if (j.status !== 'done') throw new HttpError('conflict', `job ${jobId} has no proposal to decide on`)
      j.outcome = structuredClone(outcome)
    },
  }

  readonly queue: QueuePort = {
    enqueue: async (caller, task) => {
      // Tasks never finish here, so every earlier task still counts as queued.
      const same = task.dedupeKey === undefined ? undefined : this.taskRows.find((t) => t.kind === task.kind && t.dedupeKey === task.dedupeKey)
      if (same) return { id: same.id }
      const id = this.newId()
      this.taskRows.push({ ...structuredClone(task), id, userId: caller.id })
      return { id }
    },
  }

  readonly keys: KeysPort = {
    providerKey: async (caller, provider) => this.keyRows.get(`${caller.id}:${provider}`) ?? null,
  }

  readonly conversations: ConversationsPort = {
    create: async (caller, input) => {
      let projectId: Id
      if (input.boardId !== undefined) {
        await this.boards.get(caller, input.boardId, { access: 'read' })
        projectId = this.boardRows.get(input.boardId)!.projectId
      } else {
        if (!this.projectMembers.get(input.projectId)?.has(caller.id)) throw new HttpError('not_found', `project ${input.projectId} not found`)
        projectId = input.projectId
      }
      if (input.title !== undefined) checkLength('title', input.title, AI_TABLE_LIMITS.conversationTitle)
      const at = this.now()
      const c: MemoryConversation = {
        id: this.newId(),
        projectId,
        boardId: input.boardId ?? null,
        title: input.title ?? null,
        summary: null,
        createdAt: at,
        updatedAt: at,
        userId: caller.id,
        messages: [],
      }
      this.conversationRows.set(c.id, c)
      return publicConversation(c)
    },
    get: async (caller, conversationId) => publicConversation(this.ownConversation(caller.id, conversationId)),
    appendMessage: async (caller, conversationId, message) => {
      const c = this.ownConversation(caller.id, conversationId)
      checkLength('text', message.text, AI_TABLE_LIMITS.messageText)
      if (message.id !== undefined && !UUID.test(message.id)) throw new HttpError('invalid_input', `message id ${message.id} is not a lowercase UUID`)
      const id = message.id ?? this.newId()
      if (this.messageIds.has(id)) throw new HttpError('conflict', `message ${id} already exists`)
      const m: AiMessage = {
        id,
        conversationId,
        role: message.role,
        text: message.text,
        actions: structuredClone(message.actions ?? []),
        batchId: message.batchId ?? null,
        createdAt: this.now(),
      }
      this.messageIds.add(id)
      c.messages.push(m)
      c.updatedAt = m.createdAt
      return structuredClone(m)
    },
    addActions: async (caller, messageId, actions) => {
      for (const c of this.conversationRows.values()) {
        const m = c.userId === caller.id ? c.messages.find((x) => x.id === messageId) : undefined
        if (!m || !this.projectMembers.get(c.projectId)?.has(caller.id)) continue
        m.actions.push(...structuredClone(actions))
        return structuredClone(m)
      }
      throw new HttpError('not_found', `message ${messageId} not found`)
    },
    recentMessages: async (caller, conversationId, limit) => {
      const c = this.ownConversation(caller.id, conversationId)
      return structuredClone(limit > 0 ? c.messages.slice(-limit) : [])
    },
    setSummary: async (caller, conversationId, summary) => {
      const c = this.ownConversation(caller.id, conversationId)
      checkLength('summary', summary, AI_TABLE_LIMITS.conversationSummary)
      c.summary = summary
      c.updatedAt = this.now()
    },
  }

  readonly outlineCache: OutlineCachePort = {
    get: async (key) => {
      const outline = this.outlineRows.get(outlineKey(key))
      return outline ? structuredClone(outline) : null
    },
    put: async (key, outline) => {
      const n = charLength(key.fileHash)
      if (n < AI_TABLE_LIMITS.fileHashMin || n > AI_TABLE_LIMITS.fileHashMax) {
        throw new HttpError('invalid_input', `file hash must be ${AI_TABLE_LIMITS.fileHashMin} to ${AI_TABLE_LIMITS.fileHashMax} characters`)
      }
      const k = outlineKey(key)
      if (!this.outlineRows.has(k)) this.outlineRows.set(k, structuredClone(outline))
    },
  }

  readonly chunks: ChunksPort = {
    replace: async (caller, fileId, extractorVersion, chunks) => {
      this.readableFile(caller.id, fileId)
      checkChunks(extractorVersion, chunks)
      const sorted = structuredClone(chunks).sort((a, b) => a.index - b.index)
      this.chunkRows.set(fileId, { extractorVersion, chunks: sorted })
    },
    list: async (caller, fileId) => {
      this.readableFile(caller.id, fileId)
      const stored = this.chunkRows.get(fileId)
      return stored ? structuredClone(stored) : null
    },
  }

  private readableFile(userId: Id, fileId: Id): MemoryFile {
    const f = this.fileRows.get(fileId)
    if (!f || !f.readers.has(userId)) throw new HttpError('not_found', `file ${fileId} not found`)
    return f
  }

  private ownConversation(userId: Id, conversationId: Id): MemoryConversation {
    const c = this.conversationRows.get(conversationId)
    if (!c || c.userId !== userId) throw new HttpError('not_found', `conversation ${conversationId} not found`)
    return c
  }
}

function publicConversation(c: MemoryConversation): AiConversation {
  const { userId: _userId, messages: _messages, ...rest } = c
  return { ...rest }
}

function outlineKey(key: OutlineKey): string {
  return JSON.stringify([key.fileHash, key.promptVersion, key.model])
}

/** Characters as Postgres `length()` counts them: code points, not UTF-16 units. */
function charLength(s: string): number {
  return [...s].length
}

// A NUL, or a surrogate without its pair: Postgres text can't hold either.
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/** Everything `file_extractions` and `file_chunks` would reject, checked before anything is stored. */
function checkChunks(extractorVersion: string, chunks: FileChunk[]): void {
  const n = charLength(extractorVersion)
  if (n < 1 || n > AI_TABLE_LIMITS.extractorVersion) {
    throw new HttpError('invalid_input', `extractorVersion must be 1 to ${AI_TABLE_LIMITS.extractorVersion} characters`)
  }
  const seen = new Set<number>()
  for (const c of chunks) {
    if (!Number.isInteger(c.index) || c.index < 0) throw new HttpError('invalid_input', `chunk index ${c.index} is not a whole number from 0`)
    if (seen.has(c.index)) throw new HttpError('invalid_input', `chunk index ${c.index} appears twice`)
    seen.add(c.index)
    if (c.page !== null && (!Number.isInteger(c.page) || c.page < 1)) throw new HttpError('invalid_input', `chunk page ${c.page} is not a whole number from 1`)
    checkLength(`chunk ${c.index} text`, c.text, AI_TABLE_LIMITS.chunkText)
    if (UNSTORABLE.test(c.text)) throw new HttpError('invalid_input', `chunk ${c.index} text has a NUL or an unpaired surrogate`)
  }
}

function checkLength(field: string, value: string, max: number): void {
  if (charLength(value) > max) throw new HttpError('invalid_input', `${field} is longer than ${max} characters`)
}
