/**
 * C-3 AI jobs and stream format (shared contract, PRD §8, Study Friend §8.1).
 *
 * Author: Track C (AI & Friend, @nicklj22). Reviewers: Track A (Canvas & UX), Track B (Backend & Platform).
 *
 * Wire format: POST /ai/jobs with an `AiJobRequest` body. The response is
 * NDJSON (`application/x-ndjson`): one `AiStreamEvent` per line, in order.
 * The real client parses it into an AsyncIterable; the mock replays fixtures.
 *
 * Guarantees from the server:
 *   - The first event is always `job`. The last is always `done` or `error`.
 *   - Ops in `ops` events use final IDs (the server maps the model's temporary
 *     keys) and already have coordinates from the layout step. The model never
 *     chooses positions.
 *   - Every streamed op passes `validateBatch` against the board at `baseVersion`.
 *   - After an `error`, the ops already sent are still valid and can be accepted.
 *   - Deletes, when a job proposes any, arrive in their own `ops` event followed
 *     by a `warning`, so the UI can ask before accepting them.
 *
 * Guarantees from the real client:
 *   - A response that ends without `done` or `error` becomes
 *     `error { code: 'internal', retryable: true }`. Proxies can cut NDJSON cleanly.
 *   - Aborting ends the stream with `error { code: 'cancelled' }`. It never throws `AbortError`.
 */

import type { Op, OpBatch } from './ops'
import type { Id, MasteryStatus } from './types'

// ---------------------------------------------------------------- requests

/** What the user gives the AI. */
export type AiInput =
  | { kind: 'text'; text: string }
  | { kind: 'file'; fileId: Id }
  | { kind: 'url'; url: string }
  | { kind: 'topic'; topic: string }

/** Optional model override (BYOK, PRD §9.1). Omit to use the workspace routing. */
export interface ModelChoice {
  provider: 'anthropic' | 'openai' | 'gemini' | 'openrouter' | 'ollama'
  model: string
}

export type ExpandMode = 'deeper' | 'example' | 'analogy'

interface AiJobBase {
  boardId: Id
  /** Board version the client is looking at. */
  baseVersion: number
  model?: ModelChoice
}

/** Phase 1 jobs. More kinds (fill_gaps, reorganize, tasks_from_notes, quiz) get added here later. */
export type AiJobRequest =
  | (AiJobBase & {
      kind: 'generate_map'
      input: AiInput
      /** Where to put the staging area. Defaults to the right of the existing map. */
      anchor?: { x: number; y: number }
      /** Generate inside an existing box instead of creating new boxes. */
      targetClusterId?: Id
    })
  | (AiJobBase & {
      kind: 'expand_node'
      nodeId: Id
      mode: ExpandMode
      /**
       * Text the user highlighted in the node's brief, at most `LIMITS.maxContentLength` characters.
       * The new nodes are about this passage but still attach to `nodeId`, and the server still places them.
       * An empty or blank string counts as no selection.
       */
      selection?: string
    })
  | (AiJobBase & {
      kind: 'import_markdown'
      markdown: string
    })
  /** One Friend turn (Study Friend §7). */
  | (AiJobBase & {
      kind: 'chat'
      /** `null` starts a new conversation. Its id comes back on the `job` event. */
      conversationId: Id | null
      message: string
      selection?: { nodeIds: Id[]; clusterIds: Id[] }
      attachments?: { fileId: Id }[]
    })

export type AiJobKind = AiJobRequest['kind']

// ---------------------------------------------------------------- stream

export type AiStage = 'ingest' | 'outline' | 'connect' | 'validate' | 'layout'

export type AiErrorCode =
  | 'quota_exceeded'
  | 'provider_error'
  | 'provider_auth' // BYOK key rejected
  | 'input_unreadable' // file couldn't be parsed
  | 'invalid_output' // model output failed validation after retry
  | 'cancelled'
  | 'internal'

/**
 * What Friend applies right away, with no accept step (Study Friend §7.2): navigation, and the
 * caller's private mastery after a quiz answer. Content changes are never actions; they are proposals.
 */
export type FriendAction =
  | { kind: 'focus'; target: { nodeId: Id } | { clusterId: Id } | { fileId: Id; page?: number } }
  /** `ordered` draws the nodes as a path, in order. */
  | { kind: 'highlight'; nodeIds: Id[]; ordered?: boolean }
  | { kind: 'open_brief'; nodeId: Id }
  | { kind: 'open_material'; fileId: Id; page?: number }
  | { kind: 'set_filter'; filter: 'not_started' | 'learning' | 'needs_review' | 'none' }
  /**
   * A quiz answer in chat changed the caller's mastery of a node (Friend FR9, LX K2). The client saves it
   * with `boards.setProgress`, so it stays private. Never sent while the caller's progress tracking is off (LX15).
   */
  | { kind: 'set_mastery'; nodeId: Id; status: MasteryStatus }

export type AiStreamEvent =
  /**
   * Always first. `batchId` is the id the proposal will have.
   * `conversationId` is set on chat jobs: the new conversation's id when the request had `null`.
   */
  | { type: 'job'; jobId: Id; batchId: Id; kind: AiJobKind; conversationId?: Id }
  /** Progress for the UI. `fraction` is 0–1 when known. */
  | { type: 'progress'; stage: AiStage; message?: string; fraction?: number }
  /** Ops to add to the proposal, in order. Render as ghost cards. */
  | { type: 'ops'; ops: Op[] }
  /** Something was dropped or fixed (e.g. "Removed 2 duplicate nodes"). Not fatal. */
  | { type: 'warning'; message: string }
  | { type: 'usage'; model: string; tokensIn: number; tokensOut: number; costUsd?: number }
  /** Friend's reply, streamed as text between start and end. */
  | { type: 'message_start'; messageId: Id }
  | { type: 'message_delta'; messageId: Id; text: string }
  | { type: 'message_end'; messageId: Id }
  /** Quick-reply chips under a message. `multi` lets the user pick more than one. */
  | { type: 'choices'; messageId: Id; options: { id: string; label: string }[]; multi?: boolean }
  /** Applied by the client as soon as it arrives. */
  | { type: 'action'; action: FriendAction }
  /**
   * Terminal. The complete proposal (state 'proposed'), equal to all `ops` events combined.
   * `null` only for a chat turn that proposed no changes: a batch with no ops fails `validateBatch`.
   */
  | { type: 'done'; batch: OpBatch | null }
  /** Terminal. */
  | { type: 'error'; code: AiErrorCode; message: string; retryable: boolean }

// ---------------------------------------------------------------- outcome

/** Sent after the user decides. Counts are nodes, matching the PRD §12 metric. */
export interface AiJobOutcome {
  decision: 'accepted_all' | 'accepted_partial' | 'rejected'
  proposedNodes: number
  acceptedNodes: number
  /** Nodes the user edited before accepting. */
  editedNodes?: number
}
