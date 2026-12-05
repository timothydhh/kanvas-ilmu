/**
 * The real C-4 ports (Track B, B0.10): what the AI module (`server/src/ai/`, Track C) may ask of
 * the server, over Postgres, object storage and the job queue. The interfaces and their rules are
 * in `server/src/ai/ports.ts`; Track C's contract suite (`ports.contract.ts`) runs against this.
 *
 * The server connects as the database owner, so row-level security doesn't apply here: every
 * call checks the caller's role itself, the same way the C-2 routes do. Missing and hidden rows
 * both answer `not_found`, so ids don't leak.
 */
import type { AiJobOutcome } from '../../../src/shared/ai'
import type { Role } from '../../../src/shared/api'
import type { BoardSnapshot, Id, MasteryStatus } from '../../../src/shared/types'
import type {
  AiBoard,
  AiCaller,
  AiConversation,
  AiFile,
  AiJobFinish,
  AiJobStart,
  AiMessage,
  AiPorts,
  AiTask,
  FileChunk,
  FileChunks,
  MessageAction,
  NewConversation,
  NewMessage,
  OutlineKey,
  Provider,
} from '../ai/ports'
import { AI_TABLE_LIMITS } from '../ai/ports'
import { isDbError, type Sql } from '../db/sql'
import { HttpError } from '../errors'
import type { ObjectStorage } from '../files/storage'
import { decryptProviderKey } from '../keys/crypto'
import type { Queue } from '../queue/queue'

const RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID.test(s.toLowerCase())

/** Where the caller is recorded in a queued task's payload, so the handler can act as that user. */
export const CALLER_KEY = '_caller'

export interface PgPortsDeps {
  sql: Sql
  storage: ObjectStorage
  queue: Pick<Queue, 'enqueue'>
  /** Files larger than this are refused before their bytes are read (the extractors have no size cap of their own). */
  maxFileBytes: number
  /** `PROVIDER_KEY_SECRET`. Without it, BYOK is off and every call uses the platform key. */
  keySecret?: Buffer
  /** Decryption failures (rotated secret, damaged row). The call then falls back to the platform key. */
  logError?: (message: string, err: unknown) => void
}

const notFound = (what: string) => new HttpError('not_found', `${what} not found`)
const iso = (v: unknown) => new Date(v as string).toISOString()
/** Postgres `length()` counts code points, not UTF-16 units. */
const chars = (s: string) => [...s].length

function checkLength(value: string, max: number, what: string) {
  if (chars(value) > max) throw new HttpError('invalid_input', `${what} is longer than ${max} characters`, undefined, undefined, false)
}

/**
 * U19 starter limit: within it, a user's first AI job in a project costs nothing from the monthly
 * allowance. 30 pages is about 20–25k input tokens, roughly one normal map call.
 */
export const STARTER = { maxFiles: 3, maxBytes: 10 * 1024 * 1024, maxPages: 30 } as const

export function createPgAiPorts(deps: PgPortsDeps): AiPorts {
  const { sql, storage, queue } = deps

  async function projectRole(projectId: string, userId: string): Promise<Role | null> {
    const { rows } = await sql.query<{ role: Role | null }>(`select public.project_role_of($1::uuid, $2::uuid) as role`, [projectId, userId])
    return rows[0]?.role ?? null
  }

  // ------------------------------------------------------------------ conversations

  type ConvRow = { id: string; project_id: string; board_id: string | null; title: string | null; summary: string | null; created_at: unknown; updated_at: unknown }
  const CONV_COLS = 'id, project_id, board_id, title, summary, created_at, updated_at'
  const toConversation = (r: ConvRow): AiConversation => ({
    id: r.id,
    projectId: r.project_id,
    boardId: r.board_id,
    title: r.title,
    summary: r.summary,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  })

  /** The caller's own conversation, while they can still see its project. */
  async function ownConversation(caller: AiCaller, conversationId: Id): Promise<ConvRow> {
    if (!isUuid(conversationId)) throw notFound('conversation')
    const { rows } = await sql.query<ConvRow>(
      `select ${CONV_COLS} from conversations c
        where c.id = $1 and c.user_id = $2 and public.project_role_of(c.project_id, $2::uuid) is not null`,
      [conversationId, caller.id],
    )
    if (!rows[0]) throw notFound('conversation')
    return rows[0]
  }

  /** Throws not_found unless the caller can read the file, as `files.get` does. */
  async function readableFile(caller: AiCaller, fileId: Id): Promise<void> {
    if (!isUuid(fileId)) throw notFound('file')
    const { rows } = await sql.query<{ role: Role | null }>(
      `select public.project_role_of(f.project_id, $2::uuid) as role from files f where f.id = $1`,
      [fileId, caller.id],
    )
    if (!rows[0]?.role) throw notFound('file')
  }

  type MsgRow = { id: string; conversation_id: string; role: AiMessage['role']; text: string; actions: MessageAction[] | null; batch_id: string | null; created_at: unknown }
  const toMessage = (r: MsgRow): AiMessage => ({
    id: r.id,
    conversationId: r.conversation_id,
    role: r.role,
    text: r.text,
    actions: r.actions ?? [],
    batchId: r.batch_id,
    createdAt: iso(r.created_at),
  })

  return {
    boards: {
      async get(caller, boardId, options): Promise<AiBoard> {
        if (!isUuid(boardId)) throw notFound('board')
        const { rows } = await sql.query<{ id: string; version: number; snapshot: BoardSnapshot; role: Role | null }>(
          `select b.id, b.version, b.snapshot, public.project_role_of(b.project_id, $2::uuid) as role from boards b where b.id = $1`,
          [boardId, caller.id],
        )
        const b = rows[0]
        if (!b || !b.role) throw notFound('board')
        // A job that proposes changes needs someone who could accept them.
        if ((options?.access ?? 'edit') === 'edit' && RANK[b.role] < RANK.editor) throw new HttpError('forbidden', 'this needs the editor role')
        // The caller's own mastery only (U21): Friend picks what to study next and grades quizzes from it.
        // No row for a node means "not started", so it's left out. `progressTracking` stays absent until the
        // per-project setting exists; Friend then treats tracking as on.
        const progressRows = await sql.query<{ node_id: string; status: MasteryStatus }>(
          `select node_id, status from user_node_progress where user_id = $1 and board_id = $2`,
          [caller.id, b.id],
        )
        const progress: Record<Id, MasteryStatus> = {}
        for (const r of progressRows.rows) progress[r.node_id] = r.status
        return { id: b.id, version: b.version, snapshot: structuredClone(b.snapshot), progress }
      },
    },

    files: {
      async get(caller, fileId): Promise<AiFile> {
        if (!isUuid(fileId)) throw notFound('file')
        const { rows } = await sql.query<{
          id: string; name: string; mime_type: string; size_bytes: string | number; page_count: number | null; status: string; storage_path: string; role: Role | null
        }>(
          `select f.id, f.name, f.mime_type, f.size_bytes, f.page_count, f.status, f.storage_path,
                  public.project_role_of(f.project_id, $2::uuid) as role
             from files f where f.id = $1`,
          [fileId, caller.id],
        )
        const f = rows[0]
        if (!f || !f.role) throw notFound('file')
        if (f.status === 'failed') throw new HttpError('invalid_input', `${f.name} failed to upload; upload it again`, undefined, undefined, false)
        if (f.status !== 'ready') throw new HttpError('conflict', `${f.name} is not ready yet`)
        const size = Number(f.size_bytes)
        // Checked before reading: the bytes are held in memory and handed to the extractors.
        if (size > deps.maxFileBytes) throw new HttpError('invalid_input', `${f.name} is too large to read`, undefined, undefined, false)
        const bytes = await storage.get(f.storage_path)
        if (bytes.byteLength > deps.maxFileBytes) throw new HttpError('invalid_input', `${f.name} is too large to read`, undefined, undefined, false)
        return { id: f.id, name: f.name, mimeType: f.mime_type, sizeBytes: bytes.byteLength, pageCount: f.page_count, bytes: new Uint8Array(bytes) }
      },
    },

    jobs: {
      async start(caller, job: AiJobStart) {
        const boardId = job.boardId !== null && isUuid(job.boardId) ? job.boardId : null
        // U19 starter discount: the caller's first job in this board's project is free when its input is
        // small (STARTER limits below). Decided here, in the same statement as the insert.
        const fileId = typeof job.inputRef?.fileId === 'string' && isUuid(job.inputRef.fileId) ? job.inputRef.fileId : null
        const { rows } = await sql.query<{ id: string }>(
          `insert into ai_jobs (user_id, board_id, kind, input_ref, provider, model, discounted)
           select $1, $2, $3, $4::jsonb, $5, $6,
             $2::uuid is not null
             and not exists (
               select 1 from ai_jobs j join boards jb on jb.id = j.board_id
                where j.user_id = $1 and jb.project_id = (select project_id from boards where id = $2))
             and (select count(*) from files f where f.project_id = (select project_id from boards where id = $2)) <= $8
             and ($7::uuid is null or exists (
               select 1 from files f where f.id = $7 and f.size_bytes <= $9 and coalesce(f.page_count, 0) <= $10))
           returning id`,
          [caller.id, boardId, job.kind, job.inputRef ? JSON.stringify(job.inputRef) : null, job.provider ?? null, job.model ?? null, fileId,
            STARTER.maxFiles, STARTER.maxBytes, STARTER.maxPages],
        )
        return { id: rows[0].id }
      },

      async finish(jobId, r: AiJobFinish) {
        if (!isUuid(jobId)) throw notFound('job')
        const { rows } = await sql.query<{ id: string }>(
          `update ai_jobs set status = $2, provider = coalesce($3, provider), model = coalesce($4, model),
                  tokens_in = $5, tokens_out = $6, cost_usd = $7, latency_ms = $8, error_code = $9, finished_at = now()
            where id = $1 and status = 'running' returning id`,
          [jobId, r.status, r.provider ?? null, r.model ?? null, r.tokensIn ?? null, r.tokensOut ?? null, r.costUsd ?? null, Math.round(r.latencyMs), r.errorCode ?? null],
        )
        if (rows[0]) return
        const exists = await sql.query(`select 1 from ai_jobs where id = $1`, [jobId])
        throw exists.rows[0] ? new HttpError('conflict', 'this job has already finished', undefined, undefined, false) : notFound('job')
      },

      async recordOutcome(caller, jobId, outcome: AiJobOutcome) {
        if (!isUuid(jobId)) throw notFound('job')
        const { rows } = await sql.query<{ status: string }>(`select status from ai_jobs where id = $1 and user_id = $2`, [jobId, caller.id])
        if (!rows[0]) throw notFound('job')
        if (rows[0].status !== 'done') throw new HttpError('conflict', 'only a finished job has an outcome', undefined, undefined, false)
        await sql.query(`update ai_jobs set outcome = $2::jsonb where id = $1`, [jobId, JSON.stringify(outcome)])
      },
    },

    queue: {
      async enqueue(caller, task: AiTask) {
        const id = await queue.enqueue({
          kind: task.kind,
          payload: { ...task.payload, [CALLER_KEY]: { id: caller.id } },
          dedupeKey: task.dedupeKey,
          runAt: task.runAt,
        })
        return { id }
      },
    },

    keys: {
      async providerKey(caller, provider: Provider) {
        if (!deps.keySecret || !isUuid(caller.id)) return null
        const { rows } = await sql.query<{ encrypted_key: string }>(
          `select encrypted_key from provider_connections where user_id = $1 and provider = $2`,
          [caller.id, provider],
        )
        if (!rows[0]) return null
        try {
          return decryptProviderKey(deps.keySecret, caller.id, provider, rows[0].encrypted_key)
        } catch (e) {
          ;(deps.logError ?? ((m, err) => console.error(m, err)))('[keys] could not decrypt a provider key; using the platform key', e)
          return null
        }
      },
    },

    conversations: {
      async create(caller, input: NewConversation) {
        if (input.title !== undefined) checkLength(input.title, AI_TABLE_LIMITS.conversationTitle, 'title')
        let projectId: string
        let boardId: string | null = null
        if (input.boardId !== undefined) {
          if (!isUuid(input.boardId)) throw notFound('board')
          const { rows } = await sql.query<{ project_id: string }>(`select project_id from boards where id = $1`, [input.boardId])
          if (!rows[0]) throw notFound('board')
          projectId = rows[0].project_id
          boardId = input.boardId
          if (!(await projectRole(projectId, caller.id))) throw notFound('board')
        } else {
          if (!isUuid(input.projectId)) throw notFound('project')
          projectId = input.projectId
          if (!(await projectRole(projectId, caller.id))) throw notFound('project')
        }
        const { rows } = await sql.query<ConvRow>(
          `insert into conversations (user_id, project_id, board_id, title) values ($1, $2, $3, $4) returning ${CONV_COLS}`,
          [caller.id, projectId, boardId, input.title ?? null],
        )
        return toConversation(rows[0])
      },

      async get(caller, conversationId) {
        return toConversation(await ownConversation(caller, conversationId))
      },

      async appendMessage(caller, conversationId, m: NewMessage) {
        const conv = await ownConversation(caller, conversationId)
        if (m.id !== undefined && !UUID.test(m.id)) throw new HttpError('invalid_input', 'a message id must be a lowercase UUID', undefined, undefined, false)
        checkLength(m.text, AI_TABLE_LIMITS.messageText, 'message text')
        try {
          const { rows } = await sql.query<MsgRow>(
            `insert into messages (id, conversation_id, role, text, actions, batch_id)
             values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5::jsonb, $6)
             returning id, conversation_id, role, text, actions, batch_id, created_at`,
            [m.id ?? null, conv.id, m.role, m.text, JSON.stringify(m.actions ?? []), m.batchId ?? null],
          )
          return toMessage(rows[0])
        } catch (e) {
          if (isDbError(e) && e.code === '23505') throw new HttpError('conflict', 'a message with this id already exists', undefined, undefined, false)
          throw e
        }
      },

      async addActions(caller, messageId, actions) {
        if (!isUuid(messageId)) throw notFound('message')
        const { rows } = await sql.query<MsgRow>(
          `update messages m set actions = coalesce(m.actions, '[]'::jsonb) || $3::jsonb
             from conversations c
            where m.id = $1 and c.id = m.conversation_id and c.user_id = $2
              and public.project_role_of(c.project_id, $2::uuid) is not null
           returning m.id, m.conversation_id, m.role, m.text, m.actions, m.batch_id, m.created_at`,
          [messageId, caller.id, JSON.stringify(actions)],
        )
        if (!rows[0]) throw notFound('message')
        return toMessage(rows[0])
      },

      async recentMessages(caller, conversationId, limit) {
        const conv = await ownConversation(caller, conversationId)
        const n = Math.max(0, Math.min(500, Math.floor(limit)))
        const { rows } = await sql.query<MsgRow>(
          `select * from (
             select id, conversation_id, role, text, actions, batch_id, created_at, seq from messages
              where conversation_id = $1 order by seq desc limit $2
           ) recent order by seq`,
          [conv.id, n],
        )
        return rows.map(toMessage)
      },

      async setSummary(caller, conversationId, summary) {
        const conv = await ownConversation(caller, conversationId)
        checkLength(summary, AI_TABLE_LIMITS.conversationSummary, 'summary')
        await sql.query(`update conversations set summary = $2 where id = $1`, [conv.id, summary])
      },
    },

    outlineCache: {
      async get(key: OutlineKey) {
        if (!validHash(key.fileHash)) return null
        const { rows } = await sql.query<{ outline: Record<string, unknown> }>(
          `select outline from ai_outline_cache where file_hash = $1 and prompt_version = $2 and model = $3`,
          [key.fileHash, key.promptVersion, key.model],
        )
        return rows[0]?.outline ?? null
      },
      async put(key: OutlineKey, outline) {
        if (!validHash(key.fileHash)) {
          throw new HttpError('invalid_input', `fileHash must be ${AI_TABLE_LIMITS.fileHashMin} to ${AI_TABLE_LIMITS.fileHashMax} characters`, undefined, undefined, false)
        }
        // The first outline for a key wins, so two jobs on one file don't fail each other.
        await sql.query(
          `insert into ai_outline_cache (file_hash, prompt_version, model, outline) values ($1, $2, $3, $4::jsonb)
           on conflict (file_hash, prompt_version, model) do nothing`,
          [key.fileHash, key.promptVersion, key.model, JSON.stringify(outline)],
        )
      },
    },

    chunks: {
      async replace(caller, fileId, extractorVersion, chunks) {
        await readableFile(caller, fileId)
        await replaceChunks(sql, fileId, extractorVersion, chunks)
        // The highest page or slide the text was on becomes the file's page count (U16), so the
        // Slides sub-canvas shows one card per real page. Formats without pages keep what they had.
        const pages = chunks.reduce((max, c) => (c.page != null && c.page > max ? c.page : max), 0)
        if (pages > 0) await sql.query(`update files set page_count = greatest(coalesce(page_count, 0), $2) where id = $1`, [fileId, pages])
      },
      async list(caller, fileId) {
        await readableFile(caller, fileId)
        return listChunks(sql, fileId)
      },
    },
  }
}

/**
 * What the chunk tables refuse: a repeated index (23505), a check constraint (23514), a fractional
 * number or an unpaired surrogate (22P02), a NUL (22P05, 22021). The replace is one statement, so
 * it rolled back whole.
 */
const REJECTED_CHUNKS = new Set(['23505', '23514', '22P02', '22P05', '22021'])

async function replaceChunks(sql: Sql, fileId: Id, extractorVersion: string, chunks: FileChunk[]): Promise<void> {
  // Only the stored fields, so an extra key on a chunk never reaches the table.
  const rows = chunks.map((c) => ({ index: c.index, page: c.page, text: c.text }))
  try {
    await sql.query(`select public.replace_file_chunks($1, $2, $3::jsonb)`, [fileId, extractorVersion, JSON.stringify(rows)])
  } catch (e) {
    if (isDbError(e) && e.code && REJECTED_CHUNKS.has(e.code)) {
      throw new HttpError('invalid_input', `these chunks can't be stored: ${e.message}`, undefined, undefined, false)
    }
    throw e
  }
}

async function listChunks(sql: Sql, fileId: Id): Promise<FileChunks | null> {
  const { rows } = await sql.query<{ extractor_version: string; chunks: FileChunk[] }>(
    `select e.extractor_version,
            coalesce((select jsonb_agg(jsonb_build_object('index', c.chunk_index, 'page', c.page, 'text', c.text) order by c.chunk_index)
                        from file_chunks c where c.file_id = e.file_id), '[]'::jsonb) as chunks
       from file_extractions e where e.file_id = $1`,
    [fileId],
  )
  return rows[0] ? { extractorVersion: rows[0].extractor_version, chunks: rows[0].chunks } : null
}

const validHash = (h: string) => typeof h === 'string' && h.length >= AI_TABLE_LIMITS.fileHashMin && h.length <= AI_TABLE_LIMITS.fileHashMax
