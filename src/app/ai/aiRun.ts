/** Pure logic for the AI prompt (A1.7): building requests and folding the C-3 stream into UI state. No React. */
import type { AiErrorCode, AiJobRequest, AiStage, AiStreamEvent } from '../../shared/ai'
import { OP_SCHEMA_VERSION, type OpBatch, type Op } from '../../shared/ops'
import type { Id } from '../../shared/types'
import type { StringKey } from '../../i18n'

// ---------------------------------------------------------------- source → request

export type AiSource =
  | { kind: 'topic'; topic: string }
  | { kind: 'text'; text: string }
  | { kind: 'url'; url: string }
  | { kind: 'file'; fileId: Id }
  /** Markdown read in the browser: goes through `import_markdown`, no model needed. */
  | { kind: 'markdown'; markdown: string }

/** A message key when the source can't be sent yet, otherwise null. */
export function validateSource(s: AiSource): StringKey | null {
  switch (s.kind) {
    case 'topic': return s.topic.trim() ? null : 'ai.error.empty'
    case 'text': return s.text.trim() ? null : 'ai.error.empty'
    case 'markdown': return s.markdown.trim() ? null : 'ai.error.empty'
    case 'file': return s.fileId ? null : 'ai.error.noFile'
    case 'url':
      try {
        const u = new URL(s.url.trim())
        return u.protocol === 'http:' || u.protocol === 'https:' ? null : 'ai.error.url'
      } catch {
        return 'ai.error.url'
      }
  }
}

export function buildRequest(s: AiSource, boardId: Id, baseVersion: number): AiJobRequest {
  const base = { boardId, baseVersion }
  switch (s.kind) {
    case 'markdown': return { ...base, kind: 'import_markdown', markdown: s.markdown }
    case 'topic': return { ...base, kind: 'generate_map', input: { kind: 'topic', topic: s.topic.trim() } }
    case 'text': return { ...base, kind: 'generate_map', input: { kind: 'text', text: s.text.trim() } }
    case 'url': return { ...base, kind: 'generate_map', input: { kind: 'url', url: s.url.trim() } }
    case 'file': return { ...base, kind: 'generate_map', input: { kind: 'file', fileId: s.fileId } }
  }
}

// ---------------------------------------------------------------- stream → state

export interface AiRunState {
  phase: 'idle' | 'running' | 'done' | 'failed'
  jobId?: Id
  stage?: AiStage
  /** 0–1 */
  fraction: number
  warnings: string[]
  /** Ops that arrived so far (kept after a failure so the UI can say what came through). */
  ops: Op[]
  batch?: OpBatch
  error?: { code: AiErrorCode | 'client'; message: string; retryable: boolean }
}

/**
 * What arrived before a run failed, as a proposed batch. C-3: ops sent before an error stay usable, so the user can
 * still review them on the canvas. `undefined` when nothing arrived or the job never started.
 */
export function partialBatch(run: AiRunState, boardId: Id, baseVersion: number): OpBatch | undefined {
  if (run.phase !== 'failed' || !run.jobId || run.ops.length === 0) return undefined
  return {
    batchId: globalThis.crypto.randomUUID(),
    schemaVersion: OP_SCHEMA_VERSION,
    boardId,
    author: { type: 'ai', id: run.jobId },
    ops: run.ops,
    state: 'proposed',
    baseVersion,
    createdAt: new Date().toISOString(),
  }
}

export const initialRun: AiRunState = { phase: 'idle', fraction: 0, warnings: [], ops: [] }

export type AiRunAction = { type: 'start' } | { type: 'client_error'; message: string } | AiStreamEvent

export function reduceRun(state: AiRunState, a: AiRunAction): AiRunState {
  switch (a.type) {
    case 'start': return { ...initialRun, phase: 'running' }
    case 'client_error': return { ...state, phase: 'failed', error: { code: 'client', message: a.message, retryable: true } }
    case 'job': return { ...state, jobId: a.jobId }
    case 'progress': return { ...state, stage: a.stage, fraction: a.fraction ?? state.fraction }
    case 'ops': return { ...state, ops: [...state.ops, ...a.ops] }
    case 'warning': return { ...state, warnings: [...state.warnings, a.message] }
    case 'usage': return state
    // Friend chat events (C-3 `chat` jobs); the prompt dialog never starts one.
    case 'message_start':
    case 'message_delta':
    case 'message_end':
    case 'choices':
    case 'action':
    case 'sources':
    case 'fact_check':
      return state
    // A `done` with no batch is a chat turn that only talks, so keep the streamed ops.
    case 'done': return a.batch ? { ...state, phase: 'done', fraction: 1, batch: a.batch, ops: a.batch.ops } : { ...state, phase: 'done', fraction: 1 }
    case 'error':
      // Cancelling is the user's choice, not a failure.
      return a.code === 'cancelled' ? { ...initialRun } : { ...state, phase: 'failed', error: { code: a.code, message: a.message, retryable: a.retryable } }
  }
}

export interface ProposalSummary {
  boxes: number
  nodes: number
  links: number
}

export function summarize(ops: readonly Op[]): ProposalSummary {
  let boxes = 0, nodes = 0, links = 0
  for (const o of ops) {
    if (o.op === 'add_cluster') boxes++
    else if (o.op === 'add_node') nodes++
    else if (o.op === 'add_edge') links++
  }
  return { boxes, nodes, links }
}

// ---------------------------------------------------------------- consuming the stream

/**
 * Feed a C-3 stream into `dispatch`, and make sure the run always ends:
 * - A stream that finishes without a terminal event (a proxy closing the response cleanly mid-stream) becomes a
 *   retryable error, so the dialog never stays "running" forever.
 * - An abort that surfaces as a thrown `AbortError`, or as a silent end, is the user's cancel, not a failure.
 * Any other thrown error is passed on to the caller.
 */
export async function consumeStream(events: AsyncIterable<AiStreamEvent>, dispatch: (action: AiRunAction) => void, signal?: AbortSignal): Promise<void> {
  const cancelled: AiRunAction = { type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false }
  let ended = false
  try {
    for await (const ev of events) {
      dispatch(ev)
      if (ev.type === 'done' || ev.type === 'error') ended = true
    }
  } catch (err) {
    if (signal?.aborted) return dispatch(cancelled)
    throw err
  }
  if (!ended) dispatch(signal?.aborted ? cancelled : { type: 'error', code: 'internal', message: 'The response ended early.', retryable: true })
}
