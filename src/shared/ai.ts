/**
 * C-3 AI jobs and stream format (shared contract, PRD §8, Study Friend §8.1).
 *
 * Author: Track C (AI & Friend, @nicklj22). Reviewers: Track A (Canvas & UX), Track B (Backend & Platform).
 *
 * Wire format: POST /ai/jobs with an `AiJobRequest` body, or POST /ai/assistant with an
 * `AssistantRequest` body (U11). The response is NDJSON (`application/x-ndjson`): one
 * `AiStreamEvent` per line, in order.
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
import type { Id, IsoDate, MasteryStatus } from './types'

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

/**
 * The technical-term menu (LX10). `explain` is the default; `more` is a longer, deeper explanation;
 * `compare` needs `compareWith`; `ask` needs `question`; `related` points at related nodes on the board.
 */
export type TermAction = 'explain' | 'more' | 'compare' | 'related' | 'ask'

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
  /**
   * The technical-term menu (LX10): the student selected `term` in the brief of `nodeId` and picked `action`.
   * The answer streams as one message (`message_start`, `message_delta`, `message_end`) for the brief to show.
   * Anything worth keeping comes as a small proposal: at most one new node for the term, linked to `nodeId`
   * (up to three for `related`), and for `compare` a `contrasts with` link when the other term is on the board.
   * `related` points at related nodes already on the board with a `highlight` action after the message, when
   * search finds any; it only asks the model for new concepts when search finds fewer than two.
   * `done` carries `null` when nothing is proposed.
   */
  | (AiJobBase & {
      kind: 'explain_term'
      nodeId: Id
      /** The selected text, at most `LIMITS.maxContentLength` characters. Must not be blank. */
      term: string
      action: TermAction
      /** What to compare the term with, at most `LIMITS.maxTitleLength` characters. Required for `compare` and only for it; blank counts as not given. */
      compareWith?: string
      /** The student's question about the term, at most 2,000 characters. Required for `ask` and only for it; blank counts as not given. */
      question?: string
    })

export type AiJobKind = AiJobRequest['kind']

/** The longest `AssistantRequest.message`, in characters: room for pasted notes or an outline. */
export const MAX_ASSISTANT_MESSAGE = 100_000

/**
 * POST /ai/assistant (C-2 `ai.assistant`, U11): one message typed into the chat window. The server picks
 * the job and streams it, so the stream keeps every guarantee above, and the first event, `job`, says in
 * `kind` which job it picked. Routing uses rules first:
 *   - files attached and an empty board: `generate_map`;
 *   - pasted text too long for a chat message: `generate_map` from the text;
 *   - "expand" or "more on" with one node selected: `expand_node`;
 *   - "explain" or "what is" with one node selected: `explain_term` on that node;
 *   - a pasted Markdown outline: `import_markdown`;
 *   - anything else, quizzes and "what next" included: `chat`, where Friend picks its own tools.
 * Whichever job runs, the message and the answer are kept in the conversation for `ai.history`.
 */
export interface AssistantRequest {
  boardId: Id
  /** Board version the client is looking at. */
  baseVersion: number
  /** What the user typed: 1 to `MAX_ASSISTANT_MESSAGE` characters, not blank. */
  message: string
  /** Files attached to this message, uploaded first with `files.upload`. At most 20. */
  fileIds?: Id[]
  /** What was selected on the board when the message was sent. */
  selection?: { nodeIds: Id[]; clusterIds: Id[] }
  /**
   * The board's conversation, from an earlier `job` event. Omit it or send `null` to start a new one.
   * An id that isn't the caller's conversation on this board also starts a new one, so a stale id kept in
   * the browser never blocks the chat. Always keep the id the `job` event names.
   */
  conversationId?: Id | null
  model?: ModelChoice
}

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

/**
 * Where an answer comes from (U14), shown as a chip under the message: a page of the student's file,
 * a node on the board, or a web page. Clicking a chip opens it.
 */
export type AiCitation =
  | { kind: 'file'; fileId: Id; page?: number; quote?: string }
  | { kind: 'node'; nodeId: Id }
  | { kind: 'web'; url: string; title: string; quote?: string }

/** What the fact-check pass found for one statement (U14). */
export type FactCheckVerdict = 'supported' | 'partly' | 'unsupported'

export interface FactCheck {
  /** A node in this job's proposal, or a message this job streamed; `quote` narrows it to one statement of the message. */
  target: { nodeId: Id } | { messageId: Id; quote?: string }
  verdict: FactCheckVerdict
  /** One sentence on why, for the ⚠ tooltip. */
  note?: string
}

export type AiStreamEvent =
  /**
   * Always first. `batchId` is the id the proposal will have.
   * `conversationId` is set on chat jobs and on every assistant job: the new conversation's id when the
   * request had none.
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
   * Where a message's answer comes from (U14), sent after its `message_end`. An empty list means the
   * answer is general knowledge: show a "General knowledge" chip instead.
   */
  | { type: 'sources'; messageId: Id; sources: AiCitation[] }
  /**
   * The fact-check pass over this job's answer (U14): at most one per job, after the last `ops` and
   * `message_end` and before `done`. A proposed node marked `unsupported` gets a ⚠ and starts unticked,
   * so accepting the proposal leaves it out unless the user picks it. A node or message with no check
   * wasn't checked, e.g. when the pass was skipped or failed.
   */
  | { type: 'fact_check'; checks: FactCheck[] }
  /**
   * Terminal. The complete proposal (state 'proposed'), equal to all `ops` events combined.
   * `null` only for a chat turn or a term answer (`explain_term`) that proposed no changes:
   * a batch with no ops fails `validateBatch`.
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

// ---------------------------------------------------------------- provider keys

/** The longest API key the server takes, after trimming. Real keys are far shorter. */
export const MAX_API_KEY_LENGTH = 512

/**
 * POST /ai/keys/test (C-2 `ai.testKey`): checks a provider key before the user saves it (BYOK, PRD §9.1).
 * The server makes one provider call that costs no tokens (it lists or looks up models), saves nothing,
 * and never logs or returns the key. It does not count against the AI quota.
 */
export interface AiKeyTestRequest {
  provider: ModelChoice['provider']
  /** Trimmed by the server. Printable characters with no spaces, at most `MAX_API_KEY_LENGTH`. */
  apiKey: string
  /** Also check that the key can use this model id (at most 100 characters). */
  model?: string
}

export type AiKeyTestCode =
  | 'provider_auth' // the provider rejected the key
  | 'model_unavailable' // the key works, but not with `model`
  | 'provider_error' // provider down, rate limiting, or no answer in time
  | 'unsupported' // the server can't check this provider's keys yet

/** Always HTTP 200: a key that fails the check is an answer, not an ApiError. */
export type AiKeyTestResult = { ok: true } | { ok: false; code: AiKeyTestCode; message: string; retryable: boolean }

// ---------------------------------------------------------------- related nodes

/**
 * `GET /ai/boards/:boardId/nodes/:nodeId/related` (C2.2, PRD D7): other nodes on the same board about
 * something close to this one, e.g. for a "Related" list in the brief. Optional query `limit`, 1 to 20,
 * default 8. Needs read access to the board; a node not on it is a 404. Starts no job and changes nothing.
 */
export interface RelatedNodesResponse {
  nodeId: Id
  /** Best first. Never the node itself, nor a node an edge already joins to it. */
  related: { nodeId: Id; score: number }[]
  /**
   * `embeddings`: matched by meaning, so synonyms and other languages count; `score` is cosine similarity.
   * `keywords`: matched by shared words, when the server has embeddings off or the provider failed this
   * time; `score` is 0 to 1. Scores of the two aren't comparable.
   */
  method: 'embeddings' | 'keywords'
}

// ---------------------------------------------------------------- assistant history

/** One message in the chat window, as `ai.history` gives it back. */
export interface AssistantMessage {
  id: Id
  role: 'user' | 'friend'
  text: string
  createdAt: IsoDate
  /** The proposal this answer came with. The proposal itself isn't kept: decide on it before leaving. */
  batchId: Id | null
  /** The quick-reply chips the answer ended with. */
  choices?: { options: { id: string; label: string }[]; multi?: boolean }
  /** As in the `sources` event. */
  sources?: AiCitation[]
  /** The answer's own fact-check, as in its `fact_check` event (U14). A map's checks on nodes aren't kept. */
  check?: { verdict: FactCheckVerdict; note?: string }
}

/**
 * GET /ai/boards/:boardId/conversations/:conversationId (C-2 `ai.history`, U11): the latest 50 messages of
 * the caller's conversation on this board, oldest first, so the chat window can show them again after a
 * reload. A conversation that isn't the caller's on this board is a `not_found` ApiError.
 */
export interface AssistantHistory {
  conversationId: Id
  messages: AssistantMessage[]
}

// ---------------------------------------------------------------- search (U13)

/** The longest `SearchRequest.query`, in characters. */
export const MAX_SEARCH_QUERY = 500

/**
 * POST /ai/search (C-2 `ai.search`, U13, K4): what the course material says about a query, and the web when it
 * doesn't say enough. Starts no job and changes nothing.
 * Order: the board's nodes, then pages of the files its nodes cite (both "course material"), best first. Only
 * when neither covers the query well does it look on the web (Wikipedia), and web hits always come after.
 */
export interface SearchRequest {
  /** Kept for a search across all of the project's files, which needs a way to list them. Not checked yet. */
  projectId: Id
  /** The board to search, and whose cited files to search. Needs read access. Without it, only the web is searched. */
  boardId?: Id
  /** 1 to MAX_SEARCH_QUERY characters. */
  query: string
  /** Only this box, or this node and the nodes linked to it (the Spotlight scope chip, U3). An id not on the board finds nothing. */
  scope?: { clusterId: Id } | { nodeId: Id }
}

export interface SearchHit {
  /** Set on a board hit. */
  nodeId?: Id
  /** The node's title, the title of the page on the web, or for a file hit the node that cites that page ("Page 4" when none does). */
  title: string
  /** Plain text, at most about 240 characters. */
  snippet: string
  source: 'board' | 'file' | 'web'
  /** Set on a web hit. */
  url?: string
  /** Set on a file hit, with `page` when the file has pages. */
  fileId?: Id
  page?: number
  /**
   * 0 to 1: how well the hit matches the query, not whether it is true. Board and file hits are scored by
   * their words (and meaning, when the server has embeddings on); a web hit only by its rank, so it stays below 0.5.
   */
  confidence: number
  /** A note when this hit disagrees with the course material. Not set yet. */
  conflict?: string
}

export interface SearchResponse {
  /** Course material first, then the web. At most 12. */
  results: SearchHit[]
}
