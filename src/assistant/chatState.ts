/**
 * The chat window's state (U11): the messages, the answer streaming in, and the proposals it made.
 * Pure, so it is tested without a browser. The window turns `ai.assistant` events into `ChatAction`s.
 */
import type { AiCitation, AiJobKind, AiStreamEvent, AssistantMessage, FactCheck } from '../shared/ai'
import type { OpBatch } from '../shared/ops'
import type { Id } from '../shared/types'

export type ProposalStatus = 'new' | 'on_board' | 'accepted' | 'discarded'

export type ChatItem =
  | { kind: 'user'; id: string; text: string; files?: string[] }
  | {
      kind: 'friend'
      id: string
      text: string
      streaming: boolean
      choices?: { id: string; label: string }[]
      multi?: boolean
      sources?: AiCitation[]
      check?: FactCheck
    }
  | { kind: 'proposal'; id: string; jobId: Id; batch: OpBatch; nodes: number; boxes: number; unsupported: Id[]; status: ProposalStatus }
  | { kind: 'note'; id: string; text: string; tone: 'info' | 'warning' | 'error' }

export interface ChatState {
  items: ChatItem[]
  /** The board's conversation, from the last `job` event or the browser's storage. */
  conversationId: Id | null
  running: boolean
  /** What the running job is doing, for the line above the composer. */
  activity?: string
  /** Fact-checks seen in this run, applied to the proposal when `done` arrives. */
  checks: FactCheck[]
}

export const initialChat = (conversationId: Id | null = null): ChatState => ({ items: [], conversationId, running: false, checks: [] })

export type ChatAction =
  | { type: 'send'; id: string; text: string; files?: string[] }
  | { type: 'event'; event: AiStreamEvent }
  | { type: 'history'; conversationId: Id; messages: AssistantMessage[] }
  /** The conversation stored in the browser is gone: start again. */
  | { type: 'forget' }
  | { type: 'proposal'; id: string; status: ProposalStatus }
  | { type: 'client_error'; text: string }

/** What each job looks like while it runs. */
export const ACTIVITY: Record<AiJobKind, string> = {
  generate_map: 'Making a map',
  expand_node: 'Adding nodes',
  import_markdown: 'Importing your outline',
  chat: 'Thinking',
  explain_term: 'Explaining',
}

const STAGE: Record<string, string> = { ingest: 'Reading', outline: 'Outlining', connect: 'Linking', validate: 'Checking', layout: 'Placing' }

const count = (batch: OpBatch, op: string) => batch.ops.filter((o) => o.op === op).length

function updateFriend(items: ChatItem[], messageId: Id, patch: (m: Extract<ChatItem, { kind: 'friend' }>) => Extract<ChatItem, { kind: 'friend' }>): ChatItem[] {
  return items.map((it) => (it.kind === 'friend' && it.id === messageId ? patch(it) : it))
}

function onEvent(state: ChatState, e: AiStreamEvent): ChatState {
  switch (e.type) {
    case 'job':
      return { ...state, conversationId: e.conversationId ?? state.conversationId, activity: ACTIVITY[e.kind] ?? 'Working', checks: [] }
    case 'progress':
      return { ...state, activity: STAGE[e.stage] ?? state.activity }
    case 'message_start':
      return { ...state, items: [...state.items, { kind: 'friend', id: e.messageId, text: '', streaming: true }] }
    case 'message_delta':
      return { ...state, items: updateFriend(state.items, e.messageId, (m) => ({ ...m, text: m.text + e.text })) }
    case 'message_end':
      return { ...state, items: updateFriend(state.items, e.messageId, (m) => ({ ...m, streaming: false })) }
    case 'choices':
      return { ...state, items: updateFriend(state.items, e.messageId, (m) => ({ ...m, choices: e.options, ...(e.multi ? { multi: true } : {}) })) }
    case 'sources':
      return { ...state, items: updateFriend(state.items, e.messageId, (m) => ({ ...m, sources: e.sources })) }
    case 'fact_check': {
      // A check on a message shows on it; checks on nodes wait for the proposal.
      let items = state.items
      for (const c of e.checks) if ('messageId' in c.target) items = updateFriend(items, c.target.messageId, (m) => ({ ...m, check: c }))
      return { ...state, items, checks: [...state.checks, ...e.checks] }
    }
    case 'warning':
      return { ...state, items: [...state.items, { kind: 'note', id: `w-${state.items.length}`, text: e.message, tone: 'warning' }] }
    case 'done': {
      const end = { ...state, running: false, activity: undefined }
      if (!e.batch) return end
      const added = new Set(e.batch.ops.flatMap((o) => (o.op === 'add_node' ? [o.id] : [])))
      const unsupported = state.checks.flatMap((c) => (c.verdict === 'unsupported' && 'nodeId' in c.target && added.has(c.target.nodeId) ? [c.target.nodeId] : []))
      const proposal: ChatItem = { kind: 'proposal', id: e.batch.batchId, jobId: e.batch.author.id, batch: e.batch, nodes: count(e.batch, 'add_node'), boxes: count(e.batch, 'add_cluster'), unsupported, status: 'new' }
      return { ...end, items: [...end.items, proposal] }
    }
    case 'error': {
      const end = { ...state, running: false, activity: undefined }
      const text = e.code === 'cancelled' ? 'Stopped.' : e.message
      return { ...end, items: [...end.items.map((it) => (it.kind === 'friend' && it.streaming ? { ...it, streaming: false } : it)), { kind: 'note', id: `e-${state.items.length}`, text, tone: e.code === 'cancelled' ? 'info' : 'error' }] }
    }
    // Applied by the window as they arrive; nothing to show.
    case 'action':
    case 'ops':
    case 'usage':
      return state
  }
}

export function reduceChat(state: ChatState, a: ChatAction): ChatState {
  switch (a.type) {
    case 'send':
      return { ...state, running: true, activity: 'Sending', checks: [], items: [...state.items, { kind: 'user', id: a.id, text: a.text, ...(a.files?.length ? { files: a.files } : {}) }] }
    case 'event':
      return onEvent(state, a.event)
    case 'history':
      return {
        ...state,
        conversationId: a.conversationId,
        items: a.messages.map((m): ChatItem =>
          m.role === 'user'
            ? { kind: 'user', id: m.id, text: m.text }
            : {
                kind: 'friend', id: m.id, text: m.text, streaming: false,
                ...(m.choices ? { choices: m.choices.options, ...(m.choices.multi ? { multi: true } : {}) } : {}),
                ...(m.sources ? { sources: m.sources } : {}),
                ...(m.check ? { check: { target: { messageId: m.id }, ...m.check } } : {}),
              },
        ),
      }
    case 'forget':
      return { ...state, conversationId: null }
    case 'proposal':
      return { ...state, items: state.items.map((it) => (it.kind === 'proposal' && it.id === a.id ? { ...it, status: a.status } : it)) }
    case 'client_error':
      return { ...state, running: false, activity: undefined, items: [...state.items, { kind: 'note', id: `c-${state.items.length}`, text: a.text, tone: 'error' }] }
  }
}

/**
 * The proposal without some of its new nodes and everything that refers to them (U14: unsupported nodes
 * aren't accepted without a look). The canvas still validates what it gets.
 */
export function withoutNodes(batch: OpBatch, nodeIds: readonly Id[]): OpBatch {
  if (!nodeIds.length) return batch
  const out = new Set(nodeIds)
  const ops = batch.ops.flatMap((o): OpBatch['ops'] => {
    if (o.op === 'add_node' || o.op === 'update_node') return out.has(o.id) ? [] : [o]
    if (o.op === 'add_edge') return out.has(o.from) || out.has(o.to) ? [] : [o]
    if (o.op === 'move_nodes') {
      const moves = o.moves.filter((m) => !out.has(m.id))
      return moves.length ? [{ ...o, moves }] : []
    }
    return [o]
  })
  return { ...batch, ops }
}

/** Where the browser keeps a board's conversation, per user, so a reload or another account starts right. */
export const conversationKey = (userId: Id, boardId: Id) => `knot.assistant.${userId}.${boardId}`

/** The selection as the request wants it, or nothing when no node is selected. */
export function selectionOf(nodeIds: readonly Id[]): { nodeIds: Id[]; clusterIds: Id[] } | undefined {
  return nodeIds.length ? { nodeIds: [...nodeIds], clusterIds: [] } : undefined
}

/** Accept leaves out what the fact-check flagged, so it needs a node that wasn't. A proposal with no nodes (links only) can always be accepted. */
export function canAccept(item: Extract<ChatItem, { kind: 'proposal' }>): boolean {
  return item.nodes === 0 || item.unsupported.length < item.nodes
}

/** Settles with `work`, or rejects as soon as `signal` aborts, for steps that take no signal of their own. */
export function orStop<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}
