/**
 * Fake AI for the mock API (C-3). Builds a plausible `proposed` batch from the
 * request without calling any model, and streams it the way the real server will.
 * The real server computes layout; the mock lays out a simple grid so ghost cards have positions.
 */
import { MAX_API_KEY_LENGTH, MAX_SEARCH_QUERY, type AiCitation, type AiJobRequest, type AiKeyTestRequest, type AiKeyTestResult, type AiStreamEvent, type AssistantMessage, type AssistantRequest, type SearchHit, type SearchRequest, type SearchResponse } from '../shared/ai'
import type { ApiError } from '../shared/api'
import { checkBatch, OP_SCHEMA_VERSION, type Op, type OpBatch } from '../shared/ops'
import type { BoardSnapshot, ClusterTheme, EdgeLabel, Id } from '../shared/types'

const THEMES: ClusterTheme[] = ['emerald', 'amber', 'indigo', 'teal']
const MAX_NODES = 40
const COLS = 2
const CELL_W = 340
const CELL_H = 160
const PAD = 40
const HEADER = 80

export interface MockAiDeps {
  /** Latest board, or throws an ApiError (not found / forbidden). */
  board(boardId: Id): { snapshot: BoardSnapshot; version: number }
  newId(prefix: string): Id
  sleep(ms: number): Promise<void>
  now(): string
}

interface Group {
  /** Existing cluster id, or undefined to create one. */
  clusterId?: Id
  name: string
  titles: string[]
}

const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

function groupsFor(req: AiJobRequest): Group[] {
  if (req.kind === 'generate_map') {
    const i = req.input
    let name = 'Generated map'
    let titles: string[]
    if (i.kind === 'topic') {
      name = clip(i.topic.trim() || name, 40)
      titles = ['Overview', 'Key ideas', 'Worked example', 'Common pitfalls', 'Practice questions']
    } else if (i.kind === 'text') {
      titles = i.text.split(/\n+|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean).map((s) => clip(s))
      name = 'From your text'
    } else if (i.kind === 'url') {
      let host = i.url
      try { host = new URL(i.url).hostname } catch { /* keep raw */ }
      name = clip(host, 40)
      titles = ['Summary', 'Main argument', 'Evidence', 'Takeaways']
    } else {
      name = 'From your file'
      titles = ['Summary', 'Section 1', 'Section 2', 'Section 3']
    }
    return [{ clusterId: req.targetClusterId, name, titles: titles.slice(0, MAX_NODES) }]
  }
  if (req.kind === 'import_markdown') {
    const groups: Group[] = []
    for (const raw of req.markdown.split('\n')) {
      const line = raw.trim()
      const h = /^#{1,6}\s+(.*)$/.exec(line)
      const b = /^[-*+]\s+(.*)$/.exec(line)
      if (h) groups.push({ name: clip(h[1], 40), titles: [] })
      else if (b) {
        if (!groups.length) groups.push({ name: 'Imported', titles: [] })
        groups[groups.length - 1].titles.push(clip(b[1]))
      }
    }
    return groups.filter((g) => g.titles.length)
  }
  return []
}

function gridOps(groups: Group[], origin: { x: number; y: number }, newId: MockAiDeps['newId'], existing?: BoardSnapshot) {
  const ops: Op[] = []
  let x = origin.x
  let count = 0
  groups.forEach((g, gi) => {
    const titles = g.titles.slice(0, Math.max(0, MAX_NODES - count))
    if (!titles.length) return
    count += titles.length
    const rows = Math.ceil(titles.length / COLS)
    const w = PAD * 2 + COLS * CELL_W - 40
    const h = HEADER + rows * CELL_H + PAD
    let clusterId = g.clusterId
    let cx = x
    let cy = origin.y
    if (clusterId === undefined) {
      clusterId = newId('c')
      ops.push({ op: 'add_cluster', id: clusterId, name: g.name, theme: THEMES[gi % THEMES.length], x: cx, y: cy, w, h })
      x += w + 120
    } else {
      const c = existing?.clusters.find((k) => k.id === clusterId)
      if (c) { cx = c.x; cy = c.y + c.h + 40 } // below the box; the user drags nodes in on accept
    }
    let prev: Id | null = null
    titles.forEach((title, ti) => {
      const id = newId('n')
      ops.push({
        op: 'add_node', id, clusterId, kind: 'concept', title,
        x: cx + PAD + (ti % COLS) * CELL_W, y: cy + HEADER + Math.floor(ti / COLS) * CELL_H,
        data: { takeaway: `Mock takeaway for “${title}”.` },
      })
      if (prev) ops.push({ op: 'add_edge', id: newId('e'), from: prev, to: id, label: 'prerequisite of' })
      prev = id
    })
  })
  return ops
}

function expandOps(req: Extract<AiJobRequest, { kind: 'expand_node' }>, snap: BoardSnapshot, newId: MockAiDeps['newId']): Op[] {
  const n = snap.nodes.find((k) => k.id === req.nodeId)
  if (!n) return []
  const spec: { titles: string[]; label: EdgeLabel; custom?: string } =
    req.mode === 'deeper' ? { titles: [`Detail: ${clip(n.title, 40)}`, `Why ${clip(n.title, 40)} matters`], label: 'part of' }
    : req.mode === 'example' ? { titles: [`Example of ${clip(n.title, 40)}`], label: 'example of' }
    : { titles: [`${clip(n.title, 40)} is like…`], label: 'custom', custom: 'analogy' }
  const ops: Op[] = []
  spec.titles.forEach((title, i) => {
    const id = newId('n')
    ops.push({ op: 'add_node', id, clusterId: n.clusterId, kind: 'concept', title, x: n.x + i * CELL_W, y: n.y + CELL_H })
    ops.push({ op: 'add_edge', id: newId('e'), from: id, to: n.id, label: spec.label, ...(spec.custom ? { customLabel: spec.custom } : {}) })
  })
  return ops
}

/** A canned Friend turn: a short reply with quick-reply chips, and no proposal. */
async function* mockChat(req: Extract<AiJobRequest, { kind: 'chat' }>, jobId: Id, batchId: Id, signal: AbortSignal | undefined, d: MockAiDeps): AsyncGenerator<AiStreamEvent> {
  const conversationId = req.conversationId ?? d.newId('conv')
  yield { type: 'job', jobId, batchId, kind: 'chat', conversationId }
  const messageId = d.newId('msg')
  yield { type: 'message_start', messageId }
  for (const text of [`Mock reply to “${clip(req.message, 40)}”. `, 'Where should we start?']) {
    await d.sleep(20)
    if (signal?.aborted) return yield { type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false }
    yield { type: 'message_delta', messageId, text }
  }
  yield { type: 'message_end', messageId }
  yield { type: 'choices', messageId, options: [{ id: 'basics', label: 'The basics' }, { id: 'exam', label: 'Exam practice' }] }
  yield { type: 'usage', model: 'mock', tokensIn: 0, tokensOut: 12, costUsd: 0 }
  yield { type: 'done', batch: null }
}

/**
 * A canned term-menu answer (LX10): a short message, then the term as one proposed card under the node,
 * or for `related` a highlight on the node's links and no proposal.
 */
async function* mockTerm(req: Extract<AiJobRequest, { kind: 'explain_term' }>, board: { snapshot: BoardSnapshot; version: number }, jobId: Id, batchId: Id, signal: AbortSignal | undefined, d: MockAiDeps): AsyncGenerator<AiStreamEvent> {
  yield { type: 'job', jobId, batchId, kind: 'explain_term' }
  await d.sleep(40)
  if (signal?.aborted) return yield { type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false }
  const messageId = d.newId('msg')
  yield { type: 'message_start', messageId }
  yield { type: 'message_delta', messageId, text: `Mock ${req.action} for “${clip(req.term, 40)}”.` }
  yield { type: 'message_end', messageId }
  const n = board.snapshot.nodes.find((k) => k.id === req.nodeId)
  if (req.action === 'related' || !n) {
    const linked = board.snapshot.edges.flatMap((e) => (e.from === req.nodeId ? [e.to] : e.to === req.nodeId ? [e.from] : []))
    if (linked.length) yield { type: 'action', action: { kind: 'highlight', nodeIds: linked } }
    return yield { type: 'done', batch: null }
  }
  const id = d.newId('n')
  const ops: Op[] = [
    { op: 'add_node', id, clusterId: n.clusterId, kind: 'concept', title: clip(req.term), x: n.x, y: n.y + CELL_H },
    { op: 'add_edge', id: d.newId('e'), from: id, to: n.id, label: 'part of' },
  ]
  yield { type: 'ops', ops }
  yield {
    type: 'done',
    batch: { batchId, schemaVersion: OP_SCHEMA_VERSION, boardId: req.boardId, author: { type: 'ai', id: jobId }, ops, state: 'proposed', baseVersion: board.version, createdAt: d.now() },
  }
}

export async function* runMockAi(req: AiJobRequest, signal: AbortSignal | undefined, d: MockAiDeps): AsyncGenerator<AiStreamEvent> {
  const { snapshot, version } = d.board(req.boardId)
  const jobId = d.newId('job')
  const batchId = d.newId('batch')
  const cancelled = (): AiStreamEvent => ({ type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false })

  if (req.kind === 'chat') return yield* mockChat(req, jobId, batchId, signal, d)
  if (req.kind === 'explain_term') return yield* mockTerm(req, { snapshot, version }, jobId, batchId, signal, d)
  yield { type: 'job', jobId, batchId, kind: req.kind }
  const stages = ['ingest', 'outline', 'connect', 'validate', 'layout'] as const
  const ops: Op[] = []
  for (const [i, stage] of stages.entries()) {
    await d.sleep(40)
    if (signal?.aborted) return yield cancelled()
    yield { type: 'progress', stage, fraction: (i + 1) / stages.length }
    if (stage === 'layout') {
      if (req.kind === 'expand_node') ops.push(...expandOps(req, snapshot, d.newId))
      else {
        const right = Math.max(0, ...snapshot.clusters.map((c) => c.x + c.w), ...snapshot.nodes.map((n) => n.x + 300))
        const origin = req.kind === 'generate_map' && req.anchor ? req.anchor : { x: snapshot.clusters.length || snapshot.nodes.length ? right + 200 : 0, y: 0 }
        ops.push(...gridOps(groupsFor(req), origin, d.newId, snapshot))
      }
    }
  }
  if (!ops.length) {
    return yield { type: 'error', code: req.kind === 'import_markdown' ? 'input_unreadable' : 'invalid_output', message: 'Nothing to propose from this input.', retryable: false }
  }
  if (req.baseVersion !== version) yield { type: 'warning', message: 'The board changed since you asked; this proposal is based on the latest version.' }

  for (let i = 0; i < ops.length; i += 6) {
    await d.sleep(20)
    if (signal?.aborted) return yield cancelled()
    yield { type: 'ops', ops: ops.slice(i, i + 6) }
  }

  const batch: OpBatch = {
    batchId, schemaVersion: OP_SCHEMA_VERSION, boardId: req.boardId, author: { type: 'ai', id: jobId },
    ops, state: 'proposed', baseVersion: version, createdAt: d.now(),
  }
  const checked = checkBatch(snapshot, batch)
  if (!checked.ok) {
    return yield { type: 'error', code: 'invalid_output', message: checked.errors[0]?.message ?? 'Proposal failed validation', retryable: false }
  }
  yield { type: 'usage', model: 'mock', tokensIn: 0, tokensOut: ops.length * 12, costUsd: 0 }
  yield { type: 'done', batch }
}

/** The mock API's conversations, so `ai.history` can show a chat again. */
export interface MockConversations {
  /** `conversationId` when it is the caller's conversation on this board, otherwise a new one. */
  open(boardId: Id, conversationId: Id | null | undefined): Id
  append(conversationId: Id, message: AssistantMessage): void
}

const EXPAND = /^\s*(expand|more on|tell me more)\b/i
const EXPLAIN = /^\s*(?:explain|what is|what's|what are|define)\b\s*(.*?)[\s?.!]*$/is
const OUTLINE_LINE = /^\s*(#{1,6}\s|[-*+]\s)/

/** The mock's routing: the rules in `AssistantRequest`, without the server's model fallback. */
export function mockRoute(req: AssistantRequest, snapshot: BoardSnapshot, conversationId: Id): AiJobRequest {
  const base = { boardId: req.boardId, baseVersion: req.baseVersion, ...(req.model ? { model: req.model } : {}) }
  const files = req.fileIds ?? []
  const nodeIds = req.selection?.nodeIds ?? []
  const node = nodeIds.length === 1 ? snapshot.nodes.find((n) => n.id === nodeIds[0]) : undefined
  if (files.length && !snapshot.nodes.length && !snapshot.clusters.length) return { ...base, kind: 'generate_map', input: { kind: 'file', fileId: files[0] } }
  if (node && EXPAND.test(req.message)) return { ...base, kind: 'expand_node', nodeId: node.id, mode: 'deeper' }
  const explain = EXPLAIN.exec(req.message)
  if (node && explain) return { ...base, kind: 'explain_term', nodeId: node.id, term: clip(explain[1] || node.title, 200), action: 'explain' }
  const lines = req.message.split('\n').filter((l) => l.trim())
  if (lines.length >= 3 && lines.filter((l) => OUTLINE_LINE.test(l)).length >= lines.length * 0.8) return { ...base, kind: 'import_markdown', markdown: req.message }
  return {
    ...base, kind: 'chat', conversationId, message: req.message.slice(0, 10_000),
    ...(req.selection ? { selection: req.selection } : {}),
    ...(files.length ? { attachments: files.map((fileId) => ({ fileId })) } : {}),
  }
}

/**
 * The mock `ai.assistant`: routes by `mockRoute`, runs that mock job, and keeps both messages for `ai.history`.
 * It also sends U14's events so the chat window can show them: an answer cites the selected nodes, or
 * nothing (general knowledge), and the fact-check marks a proposed node titled with "pitfall" unsupported.
 */
export async function* runMockAssistant(req: AssistantRequest, signal: AbortSignal | undefined, d: MockAiDeps & { conversations: MockConversations }): AsyncGenerator<AiStreamEvent> {
  const { snapshot } = d.board(req.boardId)
  const conversationId = d.conversations.open(req.boardId, req.conversationId)
  d.conversations.append(conversationId, { id: d.newId('msg'), role: 'user', text: req.message, createdAt: d.now(), batchId: null })
  let messageId: Id | undefined
  let text = ''
  let choices: AssistantMessage['choices']
  for await (const event of runMockAi(mockRoute(req, snapshot, conversationId), signal, d)) {
    if (event.type === 'job') {
      yield { ...event, conversationId }
      continue
    }
    if (event.type === 'message_start') messageId = event.messageId
    if (event.type === 'message_delta') text += event.text
    if (event.type === 'choices') choices = { options: event.options, ...(event.multi ? { multi: true } : {}) }
    if (event.type === 'done') {
      const sources: AiCitation[] | undefined = messageId ? (req.selection?.nodeIds ?? []).slice(0, 3).map((nodeId) => ({ kind: 'node', nodeId })) : undefined
      if (messageId && sources) yield { type: 'sources', messageId, sources }
      const nodes = (event.batch?.ops ?? []).flatMap((o) => (o.op === 'add_node' ? [o] : []))
      if (nodes.length) {
        yield {
          type: 'fact_check',
          checks: nodes.map((n) => (/pitfall/i.test(n.title) ? { target: { nodeId: n.id }, verdict: 'unsupported', note: 'Mock: not found in your material.' } : { target: { nodeId: n.id }, verdict: 'supported' })),
        }
      }
      const proposed = nodes.length ? `Proposed ${nodes.length} ${nodes.length === 1 ? 'node' : 'nodes'}.` : ''
      d.conversations.append(conversationId, {
        id: messageId ?? d.newId('msg'), role: 'friend', text: text || proposed, createdAt: d.now(), batchId: event.batch?.batchId ?? null,
        ...(choices ? { choices } : {}), ...(sources ? { sources } : {}),
      })
    }
    yield event
  }
}

const KEY_PREFIX: Partial<Record<AiKeyTestRequest['provider'], string>> = { anthropic: 'sk-ant-', openai: 'sk-' }
const MODEL_PREFIX: Partial<Record<AiKeyTestRequest['provider'], string>> = { anthropic: 'claude-', openai: 'gpt-' }
const PRINTABLE = /^[\x21-\x7e]+$/

/**
 * `ai.testKey` without a provider. Same input rules as the server; throws an ApiError for bad input.
 * Only Anthropic and OpenAI keys can be checked. A key passes when it starts like that provider's keys
 * ("sk-ant-", "sk-") and a model when it starts like their model ids ("claude-", "gpt-"), so every answer can be tried.
 */
/**
 * `ai.search` offline (U13): the board's nodes by the words they share with the query, in the scope. No files and
 * no web, so a demo without the server shows course material only.
 */
export function mockSearch(req: SearchRequest, snapshot: BoardSnapshot | null): SearchResponse {
  const query = req.query.trim()
  if (!query || query.length > MAX_SEARCH_QUERY) throw { kind: 'api_error', code: 'invalid_input', message: `query must be 1 to ${MAX_SEARCH_QUERY} characters`, retryable: false } satisfies ApiError
  if (!snapshot) return { results: [] }
  const words = (t: string) => t.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1)
  const terms = [...new Set(words(query))]
  const scope = req.scope
  const linked = scope && 'nodeId' in scope ? new Set([scope.nodeId, ...snapshot.edges.flatMap((e) => (e.from === scope.nodeId ? [e.to] : e.to === scope.nodeId ? [e.from] : []))]) : null
  const inScope = snapshot.nodes.filter((n) => (!scope ? true : 'clusterId' in scope ? n.clusterId === scope.clusterId : linked!.has(n.id)))
  const results: SearchHit[] = inScope
    .map((n) => {
      const title = new Set(words(n.title))
      const rest = new Set(words(`${n.takeaway ?? ''} ${n.content ?? ''}`))
      const score = terms.length ? terms.reduce((sum, t) => sum + (title.has(t) ? 1 : rest.has(t) ? 0.5 : 0), 0) / terms.length : 0
      const snippet = (n.takeaway ?? n.content ?? '').slice(0, 240)
      return { nodeId: n.id, title: n.title, snippet, source: 'board' as const, confidence: Math.round(score * 100) / 100 }
    })
    .filter((h) => h.confidence > 0)
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 12)
  return { results }
}

export function mockTestKey(req: AiKeyTestRequest): AiKeyTestResult {
  const invalid = (message: string): ApiError => ({ kind: 'api_error', code: 'invalid_input', message, retryable: false })
  const apiKey = typeof req?.apiKey === 'string' ? req.apiKey.trim() : ''
  const model = typeof req?.model === 'string' ? req.model.trim() : req?.model
  if (!['anthropic', 'openai', 'gemini', 'openrouter', 'ollama'].includes(req?.provider)) throw invalid('Unknown provider')
  if (!apiKey || apiKey.length > MAX_API_KEY_LENGTH || !PRINTABLE.test(apiKey)) throw invalid('Invalid API key')
  if (model !== undefined && (typeof model !== 'string' || !model || model.length > 100 || !PRINTABLE.test(model))) throw invalid('Invalid model')

  const keyPrefix = KEY_PREFIX[req.provider]
  const modelPrefix = MODEL_PREFIX[req.provider]
  if (!keyPrefix || !modelPrefix) return { ok: false, code: 'unsupported', message: 'Testing keys for this provider is not supported yet.', retryable: false }
  if (!apiKey.startsWith(keyPrefix)) return { ok: false, code: 'provider_auth', message: 'The AI provider rejected the API key.', retryable: false }
  if (model !== undefined && !model.startsWith(modelPrefix)) return { ok: false, code: 'model_unavailable', message: 'The key works, but this model is not available to it.', retryable: false }
  return { ok: true }
}
