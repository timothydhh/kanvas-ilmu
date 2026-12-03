import { randomUUID } from 'node:crypto'
import type { AiJobRequest, AiStreamEvent } from '../../../../src/shared/ai'
import type { Op } from '../../../../src/shared/ops'
import type { Id } from '../../../../src/shared/types'
import type { ModelAdapter, ModelUsage } from '../model'
import type { AiBoard, AiCaller, AiConversation, AiMessage, AiPorts, MessageAction } from '../ports'
import { findAndPoint } from './actions'
import { clip, FRIEND_SYSTEM, friendMessages, FriendTurnNoClarifySchema, FriendTurnSchema, MAX_QUESTIONS, type FriendTurn } from './prompt'

/**
 * The Friend engine (C1.11, Study Friend FR2, FR3, FR6): one chat turn on top of the job stream in `runJob.ts`.
 * A turn is one structured model call. The engine stores the messages through the `conversations` port,
 * streams the reply, and acts on the intent: chips for a question, a camera move for a find, and for a
 * starter map it hands a topic back to `streamJob`, which runs the same pipeline as `generate_map`.
 */

export type ChatRequest = Extract<AiJobRequest, { kind: 'chat' }>

/** Messages sent verbatim each turn (Study Friend §7.4). Older ones live on in the summary. */
export const HISTORY_LIMIT = 20

const TITLE_CHARS = 80
const GOAL_CHARS = 500
const SUMMARY_LINES = 40
const SUMMARY_TEXT_CHARS = 200
// 40 lines of 400 stay well under the 20,000 the table allows.
const SUMMARY_LINE_CHARS = 400

/** The request's conversation, or a new one on this board titled after the first message. */
export async function openConversation(caller: AiCaller, request: ChatRequest, existing: AiConversation | undefined, ports: AiPorts): Promise<AiConversation> {
  return existing ?? ports.conversations.create(caller, { boardId: request.boardId, title: clip(oneLine(request.message), TITLE_CHARS) })
}

export interface FriendTurnInput {
  caller: AiCaller
  request: ChatRequest
  board: AiBoard
  conversation: AiConversation
}

export interface FriendTurnDeps {
  ports: AiPorts
  model: ModelAdapter
  /** The job's batch id: a starter map's message names it. */
  batchId: Id
  signal?: AbortSignal
  /** Stored message ids must be lowercase UUIDs (C-4). */
  newMessageId?: () => Id
}

export interface FriendTurnResult {
  usage: ModelUsage
  /** Set when the turn builds a starter map: what the map pipeline should outline. */
  material: { topic: string } | null
}

/**
 * Streams one turn's events after the `job` event: the reply, then its chips or camera action.
 * Both messages are stored before the reply streams, so `message_start` names a stored row.
 */
export async function* friendTurn(input: FriendTurnInput, deps: FriendTurnDeps): AsyncGenerator<AiStreamEvent, FriendTurnResult> {
  const { caller, request, board, conversation } = input
  const { conversations } = deps.ports
  const history = await conversations.recentMessages(caller, conversation.id, HISTORY_LIMIT)
  // The request schema caps a message at 10,000 characters, inside the table's 20,000.
  await conversations.appendMessage(caller, conversation.id, { role: 'user', text: request.message })

  const questionsLeft = Math.max(0, MAX_QUESTIONS - questionsAsked(history))
  deps.signal?.throwIfAborted()
  const { output, usage } = await deps.model.generate<FriendTurn>({
    task: 'friend',
    system: FRIEND_SYSTEM,
    messages: friendMessages({
      message: request.message,
      history,
      summary: conversation.summary,
      board: board.snapshot,
      selection: request.selection,
      attachments: request.attachments?.length ?? 0,
      questionsLeft,
    }),
    // Past the cap the schema has no `clarify`, so the cap holds even when the model ignores the prompt.
    schema: questionsLeft ? FriendTurnSchema : FriendTurnNoClarifySchema,
    signal: deps.signal,
  })
  deps.signal?.throwIfAborted()

  const turn = actOn(output, board, history, request.message)
  const messageId = (deps.newMessageId ?? randomUUID)()
  await conversations.appendMessage(caller, conversation.id, {
    id: messageId,
    role: 'friend',
    text: turn.text,
    actions: turn.actions,
    batchId: turn.material ? deps.batchId : null,
  })
  // This turn added two messages, so the oldest ones in the window leave it now.
  const dropped = history.slice(0, Math.max(0, history.length + 2 - HISTORY_LIMIT))
  if (dropped.length) await conversations.setSummary(caller, conversation.id, foldSummary(conversation.summary, dropped))

  if (request.attachments?.length) yield { type: 'warning', message: "Friend can't read attached files in chat yet. To build a map from a file, use Generate map." }
  // One delta: the reply arrives whole from structured output, so splitting it would only fake typing.
  yield { type: 'message_start', messageId }
  yield { type: 'message_delta', messageId, text: turn.text }
  yield { type: 'message_end', messageId }
  for (const a of turn.actions) {
    yield a.kind === 'choices' ? { type: 'choices', messageId, options: a.options, ...(a.multi ? { multi: true } : {}) } : { type: 'action', action: a }
  }
  return { usage, material: turn.material }
}

interface Acted {
  text: string
  actions: MessageAction[]
  material: { topic: string } | null
}

function actOn(turn: FriendTurn, board: AiBoard, history: AiMessage[], message: string): Acted {
  switch (turn.intent) {
    case 'clarify': {
      // Without chips it is a plain reply, and it doesn't count towards the cap.
      if (!turn.choices) return { text: turn.reply, actions: [], material: null }
      const options = turn.choices.options.map((label, i) => ({ id: `c${i + 1}`, label }))
      return { text: turn.reply, actions: [{ kind: 'choices', options, ...(turn.choices.multi ? { multi: true } : {}) }], material: null }
    }
    case 'find': {
      // The raw message works as a query too: search drops words like "where" and "find".
      const found = findAndPoint(board.snapshot, turn.query ?? message)
      return found.action ? { text: turn.reply, actions: [found.action], material: null } : { text: turn.missingReply ?? turn.reply, actions: [], material: null }
    }
    case 'build_map':
      return { text: turn.reply, actions: [], material: { topic: clip(turn.goal ?? goalSoFar(history, message), GOAL_CHARS) } }
    case 'answer':
      return { text: turn.reply, actions: [], material: null }
  }
}

/** Clarifying questions since the last starter map, counted from the stored messages. A new goal starts after a map. */
export function questionsAsked(history: readonly AiMessage[]): number {
  let asked = 0
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]
    if (m.role !== 'friend') continue
    if (m.batchId) break
    if (m.actions.some((a) => a.kind === 'choices')) asked++
  }
  return asked
}

/** The first user message since the last starter map, which is usually the goal; else the message itself. */
function goalSoFar(history: readonly AiMessage[], message: string): string {
  let goal: string | null = null
  for (const m of history) {
    if (m.role === 'friend' && m.batchId) goal = null
    else if (m.role === 'user' && goal === null) goal = m.text
  }
  return oneLine(goal ?? message)
}

/**
 * Stand-in for the small-model summary of Study Friend §7.4, with no model call: each message leaving the
 * verbatim window becomes one line. The first line stays when old lines are cut, since it is usually the goal.
 */
export function foldSummary(summary: string | null, dropped: readonly AiMessage[]): string {
  const lines = summary ? summary.split('\n') : []
  for (const m of dropped) lines.push(summaryLine(m))
  return (lines.length > SUMMARY_LINES ? [lines[0], ...lines.slice(-(SUMMARY_LINES - 1))] : lines).join('\n')
}

function summaryLine(m: AiMessage): string {
  const chips = m.actions.flatMap((a) => (a.kind === 'choices' ? a.options.map((o) => o.label) : []))
  const notes = `${chips.length ? ` [chips: ${chips.join(' | ')}]` : ''}${m.batchId ? ' [proposed a starter map]' : ''}`
  return clip(`${m.role}: ${clip(oneLine(m.text), SUMMARY_TEXT_CHARS)}${notes}`, SUMMARY_LINE_CHARS)
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/** After a starter map's ops, the camera flies to its new box so the ghost cards are in view (Study Friend Flow A). */
export function focusOnProposal(ops: readonly Op[]): AiStreamEvent[] {
  const box = ops.find((o) => o.op === 'add_cluster')
  const node = ops.find((o) => o.op === 'add_node')
  const target = box ? { clusterId: box.id } : node ? { nodeId: node.id } : null
  return target ? [{ type: 'action', action: { kind: 'focus', target } }] : []
}

/** A chat turn that builds a map calls the model twice; the job reports both. */
export function sumUsage(a: ModelUsage | null, b: ModelUsage): ModelUsage {
  if (!a) return b
  const cost = a.costUsd === undefined && b.costUsd === undefined ? undefined : (a.costUsd ?? 0) + (b.costUsd ?? 0)
  return { model: b.model, tokensIn: a.tokensIn + b.tokensIn, tokensOut: a.tokensOut + b.tokensOut, ...(cost === undefined ? {} : { costUsd: cost }) }
}

export function usageEvent(u: ModelUsage): AiStreamEvent {
  return { type: 'usage', model: u.model, tokensIn: u.tokensIn, tokensOut: u.tokensOut, ...(u.costUsd !== undefined ? { costUsd: u.costUsd } : {}) }
}
