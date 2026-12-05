/**
 * C-2 API client interface (shared contract).
 *
 * Author: Track B (Backend & AI). Reviewer: Track A (Canvas & UX).
 *
 * Every backend call the app makes goes through `KanvasApi`. There are two
 * implementations:
 *   - mock (Track A): in-memory + localStorage, selected with VITE_API=mock
 *   - real (Track B): Supabase Auth + the KNOT server
 * Components never call Supabase, providers, or fetch() directly.
 *
 * Errors: every method rejects with an `ApiError` (see `isApiError`).
 */

import type { AiJobOutcome, AiJobRequest, AiKeyTestRequest, AiKeyTestResult, AiStreamEvent, AssistantHistory, AssistantRequest, SearchRequest, SearchResponse } from './ai'
import type { BatchError, OpBatch } from './ops'
import type { BoardSnapshot, Id, IsoDate, MasteryStatus } from './types'
import type { RealtimeApi } from './realtime'

// ---------------------------------------------------------------- errors

export type ApiErrorCode =
  | 'unauthorized' // not logged in or session expired
  | 'forbidden' // logged in, but role doesn't allow it
  | 'not_found'
  | 'invalid_input' // request failed schema validation
  | 'invalid_batch' // op batch failed validateBatch; see batchErrors
  | 'conflict'
  | 'rate_limited'
  | 'quota_exceeded' // AI quota used up
  | 'offline'
  | 'internal'

export interface ApiError {
  kind: 'api_error'
  code: ApiErrorCode
  message: string
  /** Present when code is 'invalid_batch'. */
  batchErrors?: BatchError[]
  /** Safe to retry the same call. */
  retryable: boolean
}

export function isApiError(e: unknown): e is ApiError {
  return typeof e === 'object' && e !== null && (e as { kind?: unknown }).kind === 'api_error'
}

// ---------------------------------------------------------------- entities

export type Role = 'owner' | 'editor' | 'commenter' | 'viewer'

export interface User {
  id: Id
  email: string
  name: string
  avatarUrl?: string
}

export interface Session {
  user: User
  expiresAt: IsoDate
}

export interface Workspace {
  id: Id
  name: string
  role: Role
}

export interface Folder {
  id: Id
  workspaceId: Id
  /** null = top level. */
  parentId: Id | null
  name: string
  /** Sort key within the parent. */
  order: number
  archivedAt?: IsoDate
  trashedAt?: IsoDate
}

export type ProjectType = 'study' | 'project'

/**
 * A calendar day, `YYYY-MM-DD` (e.g. "2026-12-10"). No time, no timezone: the same day
 * for every viewer. Send an `<input type="date">` value as-is; never go through `Date`.
 */
export type CalendarDate = string

export interface MemberPreview {
  userId: Id
  name: string
  avatarUrl?: string
}

export interface Project {
  id: Id
  workspaceId: Id
  folderId: Id | null
  name: string
  type: ProjectType
  /** Study projects. */
  examDate?: CalendarDate
  /** Work projects. */
  deadline?: CalendarDate
  pinned: boolean
  /** 0–1. Coverage for study projects, task completion for work projects. */
  progress: number
  thumbnailUrl?: string
  members: MemberPreview[]
  /** Caller's role in this project. */
  role: Role
  updatedAt: IsoDate
  archivedAt?: IsoDate
  trashedAt?: IsoDate
}

export interface Board {
  id: Id
  projectId: Id
  name: string
  /** Increments with every applied batch. */
  version: number
  updatedAt: IsoDate
}

export interface BoardWithContent extends Board {
  snapshot: BoardSnapshot
  /** Caller's private mastery for nodes on this board. */
  progress: Record<Id, MasteryStatus>
}

/** A comment pinned to a node (U26, K7). Threads are one level deep: a reply's `parentId` is its thread's top comment. */
export interface NodeCommentRecord {
  id: Id
  boardId: Id
  nodeId: Id
  /** Absent on a thread's top comment. */
  parentId?: Id
  author: { userId: Id; displayName: string }
  text: string
  /** Meaningful on a thread's top comment: resolving it resolves the thread. */
  resolved: boolean
  createdAt: IsoDate
  updatedAt: IsoDate
}

export interface NewNodeComment {
  nodeId: Id
  /** 1 to 4000 characters. `@handle` mentions are plain text; the client renders them. */
  text: string
  /** Reply to this comment. A reply to a reply joins the same thread. */
  parentId?: Id
}

/** A person's profile (U17, K5). Visible to yourself and to people you share a project with. */
export interface Profile {
  userId: Id
  displayName: string
  nickname?: string
  avatarUrl?: string
  role?: 'student' | 'worker' | 'other'
  /** School or university, for students. */
  institution?: string
  /** Employer, for workers. */
  company?: string
}

/** Fields you can change on your own profile. `null` clears an optional field. */
export interface ProfilePatch {
  displayName?: string
  nickname?: string | null
  role?: 'student' | 'worker' | 'other' | null
  institution?: string | null
  company?: string | null
}

export interface Member {
  userId: Id
  email: string
  name: string
  avatarUrl?: string
  role: Role
  /** Invited but hasn't joined yet. */
  pending: boolean
}

export interface InviteLink {
  url: string
  role: Role
  expiresAt?: IsoDate
}

export type FileStatus = 'uploading' | 'processing' | 'ready' | 'failed'

/** One rendered page of a file (#186). `imageUrl` is a signed WebP URL valid for 1 hour; `width`/`height` are its pixels. */
export interface FilePage {
  page: number
  imageUrl: string
  width: number
  height: number
}

export interface FileRef {
  id: Id
  projectId: Id
  name: string
  mimeType: string
  sizeBytes: number
  pageCount?: number
  status: FileStatus
  url: string
}

/** Drives the save indicator (PRD F5). */
export type SaveStatus = 'saved' | 'saving' | 'offline' | 'error'

export type Unsubscribe = () => void

// ---------------------------------------------------------------- inputs

export interface ProjectQuery {
  folderId?: Id | null
  pinned?: boolean
  include?: 'active' | 'archived' | 'trashed'
  /** Most recently updated first. */
  limit?: number
}

export interface CreateProjectInput {
  workspaceId: Id
  folderId: Id | null
  name: string
  type: ProjectType
  examDate?: CalendarDate
  deadline?: CalendarDate
}

/** Omitted keys stay as they are. `examDate: null` / `deadline: null` clear the date. */
export type UpdateProjectInput = Partial<Pick<Project, 'name' | 'folderId' | 'pinned'>> & {
  examDate?: CalendarDate | null
  deadline?: CalendarDate | null
}

export interface CreateFolderInput {
  workspaceId: Id
  parentId: Id | null
  name: string
}

export type UpdateFolderInput = Partial<Pick<Folder, 'name' | 'parentId' | 'order'>>

export interface SubmitOpsResult {
  /** Board version after this batch. */
  version: number
  /** True when the batch id had already been applied (re-send). */
  duplicate: boolean
}

// ---------------------------------------------------------------- the API

export interface KanvasApi {
  auth: {
    getSession(): Promise<Session | null>
    /** Sends a magic link. Resolves once the email is sent. */
    signInWithEmail(email: string): Promise<void>
    /** Redirects to Google; the session arrives via onSessionChange. */
    signInWithGoogle(): Promise<void>
    signOut(): Promise<void>
    /** Fires on later changes only, not once on subscribe: call getSession() for the first value. */
    onSessionChange(cb: (session: Session | null) => void): Unsubscribe
  }

  workspaces: {
    list(): Promise<Workspace[]>
  }

  folders: {
    list(workspaceId: Id, include?: 'active' | 'archived' | 'trashed'): Promise<Folder[]>
    create(input: CreateFolderInput): Promise<Folder>
    /** Rename, move (parentId) or reorder (order). */
    update(id: Id, patch: UpdateFolderInput): Promise<Folder>
    /** Also archives its sub-folders and their projects (those not already archived). */
    archive(id: Id): Promise<void>
    /** Restorable for 30 days. Also trashes its sub-folders and their projects (those not already trashed). */
    trash(id: Id): Promise<void>
    /** Undoes exactly the archive/trash of this folder: items archived or trashed separately stay that way. */
    restore(id: Id): Promise<void>
  }

  projects: {
    list(workspaceId: Id, query?: ProjectQuery): Promise<Project[]>
    get(id: Id): Promise<Project>
    /** Also creates the project's first board. */
    create(input: CreateProjectInput): Promise<Project>
    update(id: Id, patch: UpdateProjectInput): Promise<Project>
    archive(id: Id): Promise<void>
    trash(id: Id): Promise<void>
    restore(id: Id): Promise<void>
  }

  boards: {
    list(projectId: Id): Promise<Board[]>
    get(boardId: Id): Promise<BoardWithContent>
    create(projectId: Id, name: string): Promise<Board>
    rename(boardId: Id, name: string): Promise<Board>
    /**
     * Persist one batch (state 'applied').
     *
     * - Idempotent by batchId: a re-send resolves with `duplicate: true`. Reusing a batchId
     *   for different ops rejects with 'invalid_input'; always make a new id per batch.
     * - Last write wins per op in phase 0: a batch made at an older `baseVersion` is applied
     *   if it is still valid. If the result's `version !== batch.baseVersion + 1`, other
     *   edits landed in between: refetch the board (boards.get) to see them.
     * - Rejects with 'conflict' (retryable) when the batch only fails because the board moved
     *   (missing ids, duplicate ids, a new cycle): refetch, rebase or drop the batch, retry.
     * - Rejects with 'invalid_batch' (not retryable, see ApiError.batchErrors) when the batch
     *   itself is wrong, and 'forbidden' for viewers and commenters.
     */
    submitOps(batch: OpBatch): Promise<SubmitOpsResult>
    /** Private mastery; never visible to other members. */
    setProgress(boardId: Id, nodeId: Id, status: MasteryStatus): Promise<void>
  }

  sharing: {
    listMembers(projectId: Id): Promise<Member[]>
    invite(projectId: Id, email: string, role: Exclude<Role, 'owner'>): Promise<Member>
    createInviteLink(projectId: Id, role: Exclude<Role, 'owner'>): Promise<InviteLink>
    acceptInvite(token: string): Promise<Project>
    updateRole(projectId: Id, userId: Id, role: Role): Promise<Member>
    removeMember(projectId: Id, userId: Id): Promise<void>
  }

  files: {
    upload(projectId: Id, file: File, onProgress?: (fraction: number) => void): Promise<FileRef>
    get(fileId: Id): Promise<FileRef>
    /**
     * Each page of a PDF drawn as an image (#186), for the sub-canvas cards and the page popup. The first call on a
     * file draws them (the server starts right after upload); while it is still drawing, the HTTP route answers
     * 202 with `[]` and this call keeps asking, for up to 3 minutes.
     * Only the first 30 pages. PDF always; PPTX, PPT and DOCX when the server has LibreOffice (the Docker image does).
     * Anything else, or a server without LibreOffice, gives `[]`: keep showing the text render. Absent in the mock API.
     */
    pages?(fileId: Id): Promise<FilePage[]>
  }

  ai: {
    /**
     * Start an AI job and stream its events (see ./ai.ts). Pass an AbortSignal to cancel.
     * Ops arrive as a 'proposed' batch; nothing touches the board until the client
     * submits the accepted ops through boards.submitOps with author { type: 'ai' }.
     */
    run(request: AiJobRequest, signal?: AbortSignal): AsyncIterable<AiStreamEvent>
    /**
     * Send one chat window message (U11). The server picks the job and streams it like `run`, with the
     * same guarantees; the `job` event's `kind` is the job it picked. See `AssistantRequest` in ./ai.ts.
     */
    assistant(request: AssistantRequest, signal?: AbortSignal): AsyncIterable<AiStreamEvent>
    /** The latest messages of the caller's conversation on a board, to show the chat again after a reload. */
    history(boardId: Id, conversationId: Id): Promise<AssistantHistory>
    /** What the board, its files and then the web say about a query (U13). See `SearchRequest` in ./ai.ts. */
    search(request: SearchRequest, signal?: AbortSignal): Promise<SearchResponse>
    /** Report what the user accepted. Feeds the acceptance-rate metric (PRD §12). */
    reportOutcome(jobId: Id, outcome: AiJobOutcome): Promise<void>
    /**
     * Check a provider API key before saving it (BYOK). A key or model that fails the check resolves
     * `{ ok: false }`; the call rejects only when it can't be made (signed out, invalid input, offline).
     */
    testKey(request: AiKeyTestRequest): Promise<AiKeyTestResult>
  }

  /**
   * The live channel (K6, `./realtime.ts`): teammates' saved batches, presence, and cursors on a board.
   * Absent when the backend has none (the mock API, or a real API without Supabase): the board then
   * works as before, refreshing to see others' changes.
   */
  realtime?: RealtimeApi

  /**
   * Profiles (U17, K5). Absent in the mock API: the app then shows the session's name and photo.
   */
  profiles?: {
    /** Your own profile. */
    me(): Promise<Profile>
    /** Someone you share a project with (`not_found` otherwise). */
    get(userId: Id): Promise<Profile>
    update(patch: ProfilePatch): Promise<Profile>
    /** PNG, JPEG or WebP, at most 2 MB. Replaces the photo, including one from Google. */
    uploadAvatar(file: Blob): Promise<Profile>
  }

  /**
   * Comments pinned to nodes (U26, K7, #141). Viewers read; commenters and up write. Absent in the mock API,
   * where the app keeps comments locally. Fetch on open for now: comments don't ride the live channel yet.
   */
  comments?: {
    /** Every comment on the board, oldest first. */
    list(boardId: Id): Promise<NodeCommentRecord[]>
    add(boardId: Id, comment: NewNodeComment): Promise<NodeCommentRecord>
    /** Resolve or reopen a thread (pass its top comment). Commenter and up. */
    resolve(commentId: Id, resolved: boolean): Promise<NodeCommentRecord>
    /** Your own comments only. */
    edit(commentId: Id, text: string): Promise<NodeCommentRecord>
    /** Your own comment, or any comment for the project owner. Removing a top comment removes its replies. */
    remove(commentId: Id): Promise<void>
  }

  /** Save state across all pending writes. */
  status: {
    get(): SaveStatus
    subscribe(cb: (status: SaveStatus) => void): Unsubscribe
  }
}
