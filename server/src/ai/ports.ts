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

import type { AiErrorCode, AiJobKind, AiJobOutcome, ModelChoice } from '../../../src/shared/ai'
import type { BoardSnapshot, Id, IsoDate } from '../../../src/shared/types'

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

// Friend conversations (tables in B1.5, Friend PRD §8.4). Private to their user.

export interface AiConversation {
  id: Id
  boardId: Id
  title: string | null
  /** Rolling summary written by the AI module every ~10 turns (Friend §7.4). */
  summary: string | null
  createdAt: IsoDate
  updatedAt: IsoDate
}

export interface AiMessage {
  id: Id
  conversationId: Id
  role: 'user' | 'friend'
  text: string
  /** Friend actions sent with this message. Typed as `FriendAction[]` once C-3 has it (#55). */
  actions: unknown[]
  /** The proposal this message came with, if any. */
  batchId: Id | null
  createdAt: IsoDate
}

export interface NewMessage {
  role: AiMessage['role']
  text: string
  actions?: unknown[]
  batchId?: Id | null
}

export interface ConversationsPort {
  /** Starts a conversation on a board the caller can read. The server maps the board to its project. */
  create(caller: AiCaller, input: { boardId: Id; title?: string }): Promise<AiConversation>
  get(caller: AiCaller, conversationId: Id): Promise<AiConversation>
  appendMessage(caller: AiCaller, conversationId: Id, message: NewMessage): Promise<AiMessage>
  /** The latest `limit` messages, oldest first. */
  recentMessages(caller: AiCaller, conversationId: Id, limit: number): Promise<AiMessage[]>
  setSummary(caller: AiCaller, conversationId: Id, summary: string): Promise<void>
}

export interface AiPorts {
  boards: BoardsPort
  files: FilesPort
  jobs: JobsPort
  queue: QueuePort
  keys: KeysPort
  conversations: ConversationsPort
}
