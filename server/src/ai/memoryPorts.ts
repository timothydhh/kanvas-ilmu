import { randomUUID } from 'node:crypto'
import type { AiJobOutcome } from '../../../src/shared/ai'
import type { BoardSnapshot, Id } from '../../../src/shared/types'
import { HttpError } from '../errors'
import type {
  AiConversation,
  AiFile,
  AiJobFinish,
  AiJobStart,
  AiJobStatus,
  AiMessage,
  AiPorts,
  AiTask,
  BoardsPort,
  ConversationsPort,
  FilesPort,
  JobsPort,
  KeysPort,
  Provider,
  QueuePort,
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
  version: number
  snapshot: BoardSnapshot
  members: Map<Id, MemberRole>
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

/** In-memory C-4 ports for tests and local development. Not for production. */
export class MemoryAiPorts implements AiPorts {
  private readonly boardRows = new Map<Id, MemoryBoard>()
  private readonly fileRows = new Map<Id, MemoryFile>()
  private readonly jobRows = new Map<Id, MemoryJob>()
  private readonly taskRows: MemoryTask[] = []
  private readonly keyRows = new Map<string, string>()
  private readonly conversationRows = new Map<Id, MemoryConversation>()

  constructor(
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly newId: () => Id = randomUUID,
  ) {}

  /** Test/dev helper: a board with its members' roles. */
  addBoard(id: Id, init: { members: Record<Id, MemberRole>; snapshot?: BoardSnapshot; version?: number }): void {
    this.boardRows.set(id, {
      id,
      version: init.version ?? 0,
      snapshot: structuredClone(init.snapshot ?? { clusters: [], nodes: [], edges: [] }),
      members: new Map(Object.entries(init.members)),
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
      const role = b?.members.get(caller.id)
      if (!b || !role) throw new HttpError('not_found', `board ${boardId} not found`)
      if ((options.access ?? 'edit') === 'edit' && READ_ONLY_ROLES.has(role)) {
        throw new HttpError('forbidden', `a ${role} cannot change board ${boardId}`)
      }
      return { id: b.id, version: b.version, snapshot: structuredClone(b.snapshot) }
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
      await this.boards.get(caller, input.boardId, { access: 'read' })
      const at = this.now()
      const c: MemoryConversation = {
        id: this.newId(),
        boardId: input.boardId,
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
      const m: AiMessage = {
        id: this.newId(),
        conversationId,
        role: message.role,
        text: message.text,
        actions: structuredClone(message.actions ?? []),
        batchId: message.batchId ?? null,
        createdAt: this.now(),
      }
      c.messages.push(m)
      c.updatedAt = m.createdAt
      return structuredClone(m)
    },
    recentMessages: async (caller, conversationId, limit) => {
      const c = this.ownConversation(caller.id, conversationId)
      return structuredClone(limit > 0 ? c.messages.slice(-limit) : [])
    },
    setSummary: async (caller, conversationId, summary) => {
      const c = this.ownConversation(caller.id, conversationId)
      c.summary = summary
      c.updatedAt = this.now()
    },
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
