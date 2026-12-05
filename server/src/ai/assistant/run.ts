import type { AiCitation, AiStreamEvent, AssistantMessage, AssistantRequest, FactCheck } from '../../../../src/shared/ai'
import type { OpBatch } from '../../../../src/shared/ops'
import type { Id } from '../../../../src/shared/types'
import { HttpError } from '../../errors'
import { answerActions, keptAnswer } from '../check/kept'
import { clip } from '../draft'
import { AI_TABLE_LIMITS, type AiCaller, type AiConversation, type AiMessage, type AiPorts, type StoredChoices } from '../ports'
import { prepareJob, streamJob, type JobDeps, type PreparedJob } from '../runJob'
import { routeMessage, type Route } from './route'

/** How many messages `ai.history` gives back. */
export const HISTORY_LIMIT = 50
/** Matches Friend's conversation titles. */
const TITLE_CHARS = 80

export interface PreparedAssistant {
  message: string
  route: Route
  job: PreparedJob
  /** The caller's conversation on this board, when the request named one. */
  conversation?: AiConversation
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The caller's conversation on this board, or undefined when the id names none, so a stale id starts a new one. */
async function ownConversation(caller: AiCaller, conversationId: Id | null | undefined, boardId: Id, ports: AiPorts): Promise<AiConversation | undefined> {
  if (!conversationId) return undefined
  try {
    const conversation = await ports.conversations.get(caller, conversationId)
    return conversation.boardId === boardId ? conversation : undefined
  } catch (err) {
    if (err instanceof HttpError && err.code === 'not_found') return undefined
    throw err
  }
}

/** Reads the board once, routes the message, and checks the job it picked, all before the 200. */
export async function prepareAssistant(caller: AiCaller, request: AssistantRequest, ports: AiPorts): Promise<PreparedAssistant> {
  const board = await ports.boards.get(caller, request.boardId)
  const conversation = await ownConversation(caller, request.conversationId, request.boardId, ports)
  const route = routeMessage(request, board.snapshot, conversation?.id ?? null)
  const job = await prepareJob(caller, route.request, ports, board)
  return { message: request.message, route, job, ...(conversation ? { conversation } : {}) }
}

/** What the chat shows for an answer that was only a proposal. */
export function proposalText(batch: OpBatch | null): string {
  if (!batch) return 'Nothing to change on the board.'
  const nodes = batch.ops.filter((o) => o.op === 'add_node').length
  const boxes = batch.ops.filter((o) => o.op === 'add_cluster').length
  if (!nodes) return 'Proposed some changes to the board.'
  return `Proposed ${plural(nodes, 'node', 'nodes')}${boxes ? ` in ${plural(boxes, 'box', 'boxes')}` : ''}.`
}

/**
 * Streams the routed job. A chat turn keeps its own conversation (Friend). Any other job doesn't, so the
 * assistant keeps the message and the answer around it, and names the conversation on the `job` event.
 * Keeping them is best effort: when the conversation can't be written, the job still runs.
 */
export async function* streamAssistant(p: PreparedAssistant, signal: AbortSignal | undefined, deps: JobDeps): AsyncGenerator<AiStreamEvent> {
  if (p.job.request.kind === 'chat') return yield* streamJob(p.job, signal, deps)
  const { caller, board } = p.job
  const { conversations } = deps.ports
  const logError = deps.logError ?? ((message: string, err: unknown) => console.error(message, err))
  const keep = async (write: () => Promise<unknown>) => {
    try {
      await write()
      return true
    } catch (err) {
      logError('assistant: could not keep a chat message', err)
      return false
    }
  }

  let conversationId = p.conversation?.id
  if (!conversationId) {
    await keep(async () => {
      conversationId = (await conversations.create(caller, { boardId: board.id, title: clip(oneLine(p.message), TITLE_CHARS) })).id
    })
  }
  const kept = conversationId ? await keep(() => conversations.appendMessage(caller, conversationId!, { role: 'user', text: clip(p.message, AI_TABLE_LIMITS.messageText) })) : false

  let text = ''
  // Kept with the answer, so a reloaded chat shows its chips and badge again (U14).
  let sources: AiCitation[] | undefined
  let check: FactCheck | undefined
  for await (const event of streamJob(p.job, signal, deps)) {
    if (event.type === 'job') {
      yield conversationId ? { ...event, conversationId } : event
      continue
    }
    if (event.type === 'message_delta') text += event.text
    if (event.type === 'sources') sources = event.sources
    // A map's checks are on its nodes, which the proposal shows; only a check on the answer itself is kept.
    if (event.type === 'fact_check') check ??= event.checks.find((c) => 'messageId' in c.target)
    if (event.type === 'done' && kept && conversationId) {
      const actions = answerActions(sources, check)
      const answer = {
        role: 'friend' as const,
        text: clip(text.trim() || proposalText(event.batch), AI_TABLE_LIMITS.messageText),
        batchId: event.batch?.batchId ?? null,
        ...(actions.length ? { actions } : {}),
      }
      await keep(() => conversations.appendMessage(caller, conversationId!, answer))
    }
    yield event
  }
}

/** A stored message as the chat window shows it, chips, sources and check included. Friend's own state and the actions it already applied stay out. */
export function toAssistantMessage(m: AiMessage): AssistantMessage {
  const chips = m.actions.find((a): a is StoredChoices => a.kind === 'choices')
  return {
    id: m.id,
    role: m.role,
    text: m.text,
    createdAt: m.createdAt,
    batchId: m.batchId,
    ...(chips ? { choices: { options: chips.options, ...(chips.multi ? { multi: true } : {}) } } : {}),
    ...keptAnswer(m),
  }
}
