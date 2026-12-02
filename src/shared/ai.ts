/**
 * C-3 AI jobs and stream format (shared contract, PRD §8).
 *
 * Author: Track B (Backend & AI). Reviewer: Track A (Canvas & UX).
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
 */

import type { Op, OpBatch } from './ops'
import type { Id } from './types'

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
    })
  | (AiJobBase & {
      kind: 'import_markdown'
      markdown: string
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

export type AiStreamEvent =
  /** Always first. `batchId` is the id the proposal will have. */
  | { type: 'job'; jobId: Id; batchId: Id; kind: AiJobKind }
  /** Progress for the UI. `fraction` is 0–1 when known. */
  | { type: 'progress'; stage: AiStage; message?: string; fraction?: number }
  /** Ops to add to the proposal, in order. Render as ghost cards. */
  | { type: 'ops'; ops: Op[] }
  /** Something was dropped or fixed (e.g. "Removed 2 duplicate nodes"). Not fatal. */
  | { type: 'warning'; message: string }
  | { type: 'usage'; model: string; tokensIn: number; tokensOut: number; costUsd?: number }
  /** Terminal. The complete proposal (state 'proposed'), equal to all `ops` events combined. */
  | { type: 'done'; batch: OpBatch }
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
