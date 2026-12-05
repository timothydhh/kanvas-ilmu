/**
 * C-4 AI ports: what the AI module (`server/src/ai/`, Track C) may ask of the rest of the server.
 *
 * Author: Track B. Reviewer: Track C. Track C wrote this starter draft (#57) so the AI module
 * can be built against it; Track B (@nathanaeljs23) owns it from here and may change it freely.
 *
 * Rules for every implementation:
 *   - Calls that touch user data take the caller and apply the same access rules as C-2.
 *   - Something missing, or hidden from the caller by RLS, throws HttpError('not_found').
 *     The two look the same on purpose, so ids don't leak.
 *   - Results are copies: the AI module may mutate them freely.
 */

import type { AiCitation, AiErrorCode, AiJobKind, AiJobOutcome, AiStreamEvent, FactCheckVerdict, FriendAction, ModelChoice } from '../../../src/shared/ai'
import type { BoardSnapshot, Id, IsoDate, MasteryStatus } from '../../../src/shared/types'

/** The signed-in user a call runs for. */
export interface AiCaller {
  id: Id
}

export type Provider = ModelChoice['provider']

// Boards

export interface AiBoard {
  id: Id
  version: number
  snapshot: BoardSnapshot
  /**
   * The caller's private mastery on this board, as C-2 `BoardWithContent.progress` gives it: a node with
   * no entry is not started. Friend uses it to pick what to study next (FR7) and to grade quizzes (FR9).
   * Optional so a port that can't read it yet still works: absent reads as "nothing started".
   */
  progress?: Record<Id, MasteryStatus>
  /**
   * Whether the caller tracks progress on this board's project (LX15). `false` means quiz answers must
   * not change mastery. Absent while the setting doesn't exist; Friend then treats tracking as on.
   */
  progressTracking?: boolean
}

export interface BoardsPort {
  /**
   * The latest board. `access: 'edit'` (the default) is for jobs that propose changes:
   * a viewer or commenter gets HttpError('forbidden'), since they could never accept the proposal.
   */
  get(caller: AiCaller, boardId: Id, options?: { access?: 'read' | 'edit' }): Promise<AiBoard>
}

// Files

export interface AiFile {
  id: Id
  name: string
  mimeType: string
  sizeBytes: number
  pageCount: number | null
  bytes: Uint8Array
}

export interface FilesPort {
  /** A file the caller can read. A file that isn't `ready` yet throws HttpError('conflict'), which is retryable. */
  get(caller: AiCaller, fileId: Id): Promise<AiFile>
}

// Jobs: one `ai_jobs` row per job

/** Same values as `ai_jobs.status`. */
export type AiJobStatus = 'running' | 'done' | 'error' | 'cancelled'

export interface AiJobStart {
  kind: AiJobKind
  boardId: Id | null
  /** What the job ran on, for debugging and the outline cache. Ids and hashes only, never the user's text. */
  inputRef?: Record<string, unknown>
  provider?: Provider
  model?: string
}

export interface AiJobFinish {
  status: Exclude<AiJobStatus, 'running'>
  provider?: Provider
  model?: string
  tokensIn?: number
  tokensOut?: number
  costUsd?: number
  latencyMs: number
  /** Set when status is 'error' or 'cancelled'. */
  errorCode?: AiErrorCode
}

export interface JobsPort {
  /** Records a running job and returns its id (the `jobId` of the C-3 `job` event). */
  start(caller: AiCaller, job: AiJobStart): Promise<{ id: Id }>
  /** Called once per job. A second call throws HttpError('conflict'). */
  finish(jobId: Id, result: AiJobFinish): Promise<void>
  /** `ai.reportOutcome` from C-2. Only the caller's own finished (`done`) job; otherwise not_found or conflict. */
  recordOutcome(caller: AiCaller, jobId: Id, outcome: AiJobOutcome): Promise<void>
}

// Background work, run by Track B's queue (B1.4). Handlers must be idempotent: delivery is at-least-once.

export interface AiTask {
  /** e.g. 'extract_file', 'summarize_conversation'. */
  kind: string
  payload: Record<string, unknown>
  /** While a task with the same kind and key is queued or running, enqueue returns its id instead of adding one. */
  dedupeKey?: string
  /** Run no earlier than this. Default: now. */
  runAt?: Date
}

export interface QueuePort {
  /** The caller is recorded with the task, so the handler can act as that user. */
  enqueue(caller: AiCaller, task: AiTask): Promise<{ id: Id }>
}

// Provider keys (BYOK)

export interface KeysPort {
  /** The caller's decrypted key for this provider, or null to use the platform key. Never sent to the browser. */
  providerKey(caller: AiCaller, provider: Provider): Promise<string | null>
}

// Limits of the AI tables (check constraints in B1.5)

/**
 * Counted in code points, as Postgres `length()` counts, so a string whose `.length` is within a limit
 * always fits. Past a limit a port throws HttpError('invalid_input'), as the table would reject the row:
 * the engine trims first.
 */
export const AI_TABLE_LIMITS = {
  messageText: 20_000,
  conversationTitle: 200,
  conversationSummary: 20_000,
  fileHashMin: 16,
  fileHashMax: 128,
  /** One extracted chunk's text. The extractor's chunks are at most 2,000 UTF-16 units (C1.2). */
  chunkText: 10_000,
  /** `extractorVersion` in `ChunksPort.replace`: 1 to this many characters. */
  extractorVersion: 100,
} as const

// Friend conversations (tables in B1.5, Friend PRD §8.4). Private to their user.

export interface AiConversation {
  id: Id
  /** Friend's memory is per project (Friend FR6). */
  projectId: Id
  /** The board it started on. null if it started on none, or that board was deleted since. */
  boardId: Id | null
  title: string | null
  /** Rolling summary written by the AI module every ~10 turns (Friend §7.4). */
  summary: string | null
  createdAt: IsoDate
  updatedAt: IsoDate
}

/** A `choices` event as kept in `messages.actions`, so a reloaded chat can show its chips again. */
export type StoredChoices = { kind: 'choices' } & Pick<Extract<AiStreamEvent, { type: 'choices' }>, 'options' | 'multi'>

/**
 * Friend's own bookkeeping, kept with the message it belongs to so a quiz or an upload can go on next turn
 * without a table of its own (Friend FR9, FR10): a quiz question with its answer, or a file map waiting for a
 * merge choice. Only the AI module reads `state`, and it is never streamed. RLS lets a user select their own
 * `messages` rows, so the owner could still read a quiz answer there; a C-2 read of messages must leave these out.
 */
export type StoredFriendState = { kind: 'friend_state'; state: Record<string, unknown> }

/** What an answer rests on, as its `sources` event sent it, so a reloaded chat shows the chips again (U14, #205). */
export type StoredSources = { kind: 'sources'; sources: AiCitation[] }

/** The answer's fact-check, as its `fact_check` event sent it, so a reloaded chat shows the badge again (U14, #205). */
export type StoredCheck = { kind: 'fact_check'; verdict: FactCheckVerdict; note?: string }

/** What `messages.actions` holds, in the order it was sent. */
export type MessageAction = FriendAction | StoredChoices | StoredFriendState | StoredSources | StoredCheck

export interface AiMessage {
  id: Id
  conversationId: Id
  role: 'user' | 'friend'
  text: string
  actions: MessageAction[]
  /** The proposal this message came with, if any. */
  batchId: Id | null
  createdAt: IsoDate
}

export interface NewMessage {
  /**
   * The id the engine minted before streaming, so `message_start` and a node's `origin.messageId` name
   * the stored row. A lowercase UUID, the form Postgres returns. An id already stored throws
   * HttpError('conflict'). Omitted, the port makes one.
   */
  id?: Id
  role: AiMessage['role']
  text: string
  actions?: MessageAction[]
  batchId?: Id | null
}

/** On a board, the conversation takes the board's project, so the two can't disagree. */
export type NewConversation =
  | { boardId: Id; projectId?: never; title?: string }
  | { projectId: Id; boardId?: never; title?: string }

export interface ConversationsPort {
  /** Needs read access to the board or project. */
  create(caller: AiCaller, input: NewConversation): Promise<AiConversation>
  get(caller: AiCaller, conversationId: Id): Promise<AiConversation>
  appendMessage(caller: AiCaller, conversationId: Id, message: NewMessage): Promise<AiMessage>
  /** The latest `limit` messages, oldest first, in append order even when appended in the same instant. */
  recentMessages(caller: AiCaller, conversationId: Id, limit: number): Promise<AiMessage[]>
  setSummary(caller: AiCaller, conversationId: Id, summary: string): Promise<void>
  /**
   * Adds actions to the end of a stored message's `actions`, e.g. a fact-check that finished after Friend stored
   * its answer (#205). Only on the caller's own conversations; otherwise HttpError('not_found'). Optional so the
   * in-memory fake can follow later.
   */
  addActions?(caller: AiCaller, messageId: Id, actions: MessageAction[]): Promise<AiMessage>
}

// Outline cache (`ai_outline_cache`, C1.9): regenerating the same file costs no model call

export interface OutlineKey {
  /** Hash of the file's bytes, e.g. SHA-256 in hex. */
  fileHash: string
  /** The outline prompt's version and the extractor's version together, so a change to either misses. */
  promptVersion: string
  model: string
}

/**
 * Takes no caller: the key is the file's content, so anyone holding the same bytes may reuse the outline.
 * Cache only outlines that depend on the file alone, never on the user's goal or board.
 */
export interface OutlineCachePort {
  /** null on a miss. Parse the result again: older code may have written it. */
  get(key: OutlineKey): Promise<Record<string, unknown> | null>
  /** A second put for the same key keeps the first outline, so two jobs on one file don't fail each other. */
  put(key: OutlineKey, outline: Record<string, unknown>): Promise<void>
}

// Extracted file text (C1.2), per file, for grounding (C1.6) and the map pipeline (C1.9)

/** One piece of a file's extracted text. */
export interface FileChunk {
  /** 0-based position across the whole file. Unique within a file. */
  index: number
  /** The page or slide (1-based) the text is on, or null for formats without pages. */
  page: number | null
  /**
   * At most `AI_TABLE_LIMITS.chunkText` characters (code points). Postgres text can't hold NUL
   * (U+0000) or an unpaired surrogate, so either throws HttpError('invalid_input'): strip them first.
   */
  text: string
}

export interface FileChunks {
  /** The `extractorVersion` the chunks were stored with, so stale ones can be re-extracted. */
  extractorVersion: string
  /** In index order. Empty if the file had no text. */
  chunks: FileChunk[]
}

/**
 * A file's chunks are readable by anyone who can read the file, and go when the file goes.
 * A file the caller can't read throws HttpError('not_found'), as in `FilesPort`.
 */
export interface ChunksPort {
  /**
   * Replaces everything stored for the file, all at once: a reader sees the old chunks or the new
   * ones, never a mix, and a task that runs twice leaves one copy. Anything the table would reject
   * (a repeated or negative index, a page below 1, text too long) throws HttpError('invalid_input')
   * and keeps what was there.
   */
  replace(caller: AiCaller, fileId: Id, extractorVersion: string, chunks: FileChunk[]): Promise<void>
  /** null if nothing was ever stored for the file. */
  list(caller: AiCaller, fileId: Id): Promise<FileChunks | null>
}

export interface AiPorts {
  boards: BoardsPort
  files: FilesPort
  jobs: JobsPort
  queue: QueuePort
  keys: KeysPort
  conversations: ConversationsPort
  outlineCache: OutlineCachePort
  chunks: ChunksPort
}
