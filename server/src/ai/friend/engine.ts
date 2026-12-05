import { randomUUID } from 'node:crypto'
import type { AiCitation, AiJobRequest, AiStreamEvent, ExpandMode } from '../../../../src/shared/ai'
import type { Op } from '../../../../src/shared/ops'
import type { BoardSnapshot, Id, MasteryStatus } from '../../../../src/shared/types'
import { HttpError } from '../../errors'
import { answerActions } from '../check/kept'
import { ANSWER_INTENTS, answerSources } from '../check/sources'
import { extractText, type ExtractedPage } from '../extract/index'
import { ExtractError, fileMaterial, MATERIAL_MAX_CHARS, type FileMaterial } from '../extract/material'
import type { ModelAdapter, ModelUsage } from '../model'
import type { AiBoard, AiCaller, AiConversation, AiFile, AiMessage, AiPorts, MessageAction, StoredChoices } from '../ports'
import { findAndPoint } from './actions'
import { attachSourcesOps, fileMapOnBoard, MERGE_CHOICES, replaceOps, starterBoxes, type MergeChoice } from './merge'
import { pickNext, type NextPick } from './path'
import { clip, FRIEND_SYSTEM, friendMessages, friendTurnSchema, MAX_QUESTIONS, type FriendTurn, type QuizContext } from './prompt'
import { chipLabel, masteryAfter, nextQuestion, pickedOption, QUIZ_MAX_QUESTIONS, quizScope, quizState } from './quiz'
import { chipText, pendingQuiz, pendingUpload, stored, tappedChip, type QuizState, type UploadState } from './state'
import { compareOps, resolveTarget } from './targets'

/**
 * The Friend engine (C1.11, C2.3, Study Friend FR2 to FR10): one chat turn on top of the job stream in `runJob.ts`.
 * A turn is one structured model call. The engine stores the messages through the `conversations` port,
 * streams the reply, and acts on the intent: chips for a question, a camera move for a find or what to study
 * next, a quiz question, and, for anything that changes the board, work it hands back to `streamJob`, which
 * runs the same pipeline as the matching job kind so the proposal streams like any other.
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
/** Most nodes one highlight lights up after citing a file. */
const MAX_HIGHLIGHT = 20

/** Chip labels the engine offers when the model gives none in the user's language. */
export const NEXT_CHIPS = { open_brief: 'Open the brief', quiz: 'Quiz me on it' } as const
export const MERGE_CHIPS: Record<MergeChoice, string> = { keep: 'Keep both', sources: 'Attach as sources', replace: 'Replace the starter map' }

/** The request's conversation, or a new one on this board titled after the first message. */
export async function openConversation(caller: AiCaller, request: ChatRequest, existing: AiConversation | undefined, ports: AiPorts): Promise<AiConversation> {
  return existing ?? ports.conversations.create(caller, { boardId: request.boardId, title: clip(oneLine(request.message), TITLE_CHARS) })
}

export interface FriendTurnInput {
  caller: AiCaller
  request: ChatRequest
  board: AiBoard
  conversation: AiConversation
  /** The first attached file, read by `prepareJob` (FR10). */
  file?: AiFile
}

export interface FriendTurnDeps {
  ports: AiPorts
  model: ModelAdapter
  /** The job's batch id: a message that comes with a proposal names it. */
  batchId: Id
  signal?: AbortSignal
  /** Stored message ids must be lowercase UUIDs (C-4). */
  newMessageId?: () => Id
  /** Ids for the ops the engine builds itself (merge choices, comparisons). */
  newId?: (prefix: string) => Id
  /** The clock, in milliseconds, for the time limit on reading a file. */
  now?: () => number
}

/** What a turn hands back to `streamJob` when it changes the board. */
export type FriendWork =
  /** A starter map for a goal (Flow A): the `generate_map` pipeline with a topic. */
  | { kind: 'map'; topic: string }
  /** A map of the attached file (FR10): the `generate_map` pipeline with the file, grounded in its pages. */
  | { kind: 'file'; material: FileMaterial; shown: number[]; pages: ExtractedPage[]; warning?: string; timedOut?: boolean }
  /** The `expand_node` pipeline on a node (FR8). */
  | { kind: 'expand'; nodeId: Id; mode: ExpandMode }
  /** A proposal the engine built with no further model call. `deleteWarning` goes after its deletes (C-3). */
  | { kind: 'ops'; ops: Op[]; deleteWarning?: string }

export interface FriendTurnResult {
  usage: ModelUsage
  /** Set when the turn changes the board: the work the job goes on to do. */
  work: FriendWork | null
}

/**
 * Streams one turn's events after the `job` event: the reply, then its chips or actions.
 * Both messages are stored before the reply streams, so `message_start` names a stored row.
 */
export async function* friendTurn(input: FriendTurnInput, deps: FriendTurnDeps): AsyncGenerator<AiStreamEvent, FriendTurnResult> {
  const { caller, request, board, conversation, file } = input
  const { conversations } = deps.ports
  const history = await conversations.recentMessages(caller, conversation.id, HISTORY_LIMIT)
  // The request schema caps a message at 10,000 characters, inside the table's 20,000.
  await conversations.appendMessage(caller, conversation.id, { role: 'user', text: request.message })

  const questionsLeft = Math.max(0, MAX_QUESTIONS - questionsAsked(history))
  // LX15: with tracking off, statuses play no part, and quiz answers change nothing.
  const trackingOff = board.progressTracking === false
  const progress = trackingOff ? undefined : board.progress
  const next = pickNext(board.snapshot, progress)
  const quiz = pendingQuiz(history)
  const graded = quiz ? gradeByPick(quiz, request.message) : null
  const upload = pendingUpload(history)
  const read = file ? await readAttached(file, deps) : null
  const warnings: string[] = []
  const others = (request.attachments?.length ?? 0) - 1
  if (file && others > 0) warnings.push(`Friend reads one file per message, so ${others === 1 ? 'the other file was' : `the other ${others} files were`} left out.`)
  if (read?.problem) warnings.push(read.problem)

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
      questionsLeft,
      next,
      ...(trackingOff ? { trackingOff } : {}),
      ...(quiz ? { quiz: quizContext(board.snapshot, quiz, graded) } : {}),
      ...(file ? { attached: { name: file.name, ...(read?.problem ? { problem: read.problem } : {}), others: Math.max(0, others) } } : {}),
      ...(upload ? { upload: uploadContext(board.snapshot, upload.upload) } : {}),
    }),
    // Only the intents that can apply: past the cap there is no `clarify`, so the cap holds even when the model ignores the prompt.
    schema: friendTurnSchema({ clarify: questionsLeft > 0, file: file ? (read?.problem ? 'unreadable' : 'readable') : null, merge: upload !== null }),
    signal: deps.signal,
  })
  deps.signal?.throwIfAborted()

  const turn = await actOn(output, { caller, request, board, history, next, progress, trackingOff, quiz, graded, upload, file, read, deps })
  const messageId = (deps.newMessageId ?? randomUUID)()
  // U14: what an answer rests on, as chips; none means general knowledge. Kept with the message for a reload.
  let sources: AiCitation[] | undefined
  if (ANSWER_INTENTS.has(output.intent)) {
    const about = [...(request.selection?.nodeIds ?? []), ...pointedAt(turn), ...(turn.work?.kind === 'expand' ? [turn.work.nodeId] : [])]
    const fileId = file && read && !read.problem ? file.id : undefined
    sources = answerSources({ snapshot: board.snapshot, message: request.message, reply: turn.text, about, ...(fileId ? { fileId } : {}) })
  }
  await conversations.appendMessage(caller, conversation.id, {
    id: messageId,
    role: 'friend',
    text: turn.text,
    actions: [...turn.actions, ...answerActions(sources, undefined)],
    batchId: turn.work ? deps.batchId : null,
  })
  // This turn added two messages, so the oldest ones in the window leave it now.
  const dropped = history.slice(0, Math.max(0, history.length + 2 - HISTORY_LIMIT))
  if (dropped.length) await conversations.setSummary(caller, conversation.id, foldSummary(conversation.summary, dropped))

  for (const message of warnings) yield { type: 'warning', message }
  // One delta: the reply arrives whole from structured output, so splitting it would only fake typing.
  yield { type: 'message_start', messageId }
  yield { type: 'message_delta', messageId, text: turn.text }
  yield { type: 'message_end', messageId }
  if (sources) yield { type: 'sources', messageId, sources }
  for (const a of turn.actions) {
    // Friend's own state stays on the server: a quiz's answer must not reach the client.
    if (a.kind === 'friend_state') continue
    // Stored sources and fact-checks (#205) go out as their own `sources` / `fact_check` events, not as actions.
    if (a.kind === 'sources' || a.kind === 'fact_check') continue
    yield a.kind === 'choices' ? { type: 'choices', messageId, options: a.options, ...(a.multi ? { multi: true } : {}) } : { type: 'action', action: a }
  }
  return { usage, work: turn.work }
}

/** The nodes a turn's actions point at. */
function pointedAt(turn: Acted): Id[] {
  return turn.actions.flatMap((a) => {
    if (a.kind === 'focus') return 'nodeId' in a.target ? [a.target.nodeId] : []
    if (a.kind === 'open_brief') return [a.nodeId]
    if (a.kind === 'highlight') return a.nodeIds
    return []
  })
}

interface Acted {
  text: string
  actions: MessageAction[]
  work: FriendWork | null
}

interface TurnContext {
  caller: AiCaller
  request: ChatRequest
  board: AiBoard
  history: AiMessage[]
  next: NextPick
  /** The caller's mastery, or undefined when unknown or tracking is off. */
  progress: Record<Id, MasteryStatus> | undefined
  trackingOff: boolean
  quiz: QuizState | null
  graded: Graded | null
  upload: { upload: UploadState; message: AiMessage } | null
  file: AiFile | undefined
  read: Read | null
  deps: FriendTurnDeps
}

async function actOn(turn: FriendTurn, c: TurnContext): Promise<Acted> {
  const { snapshot } = c.board
  const say = (text = turn.reply, actions: MessageAction[] = [], work: FriendWork | null = null): Acted => ({ text, actions, work })
  const missing = () => say(turn.missingReply ?? turn.reply)
  const named = { snapshot, query: turn.query, selection: c.request.selection, history: c.history }

  switch (turn.intent) {
    case 'clarify': {
      // Without chips it is a plain reply, and it doesn't count towards the cap.
      if (!turn.choices) return say()
      const options = turn.choices.options.map((label, i) => ({ id: `c${i + 1}`, label }))
      return say(turn.reply, [{ kind: 'choices', options, ...(turn.choices.multi ? { multi: true } : {}) }])
    }
    case 'find': {
      // The raw message works as a query too: search drops words like "where" and "find".
      const found = findAndPoint(snapshot, turn.query ?? c.request.message)
      return found.action ? say(turn.reply, [found.action]) : missing()
    }
    case 'build_map':
      return say(turn.reply, [], { kind: 'map', topic: clip(turn.goal ?? goalSoFar(c.history, c.request.message), GOAL_CHARS) })
    case 'answer':
      return say()

    case 'next': {
      // FR7: the pick was made before the call, so the reply already names it.
      if (c.next.status !== 'pick') return say()
      return say(turn.reply, [{ kind: 'focus', target: { nodeId: c.next.node.id } }, engineChips(NEXT_CHIPS, turn.choices)])
    }
    case 'open_brief': {
      const target = resolveTarget(named, { boxes: false })
      return target?.kind === 'node' ? say(turn.reply, [{ kind: 'open_brief', nodeId: target.node.id }]) : missing()
    }
    case 'expand': {
      // FR8: the reply explains in chat; the nodes come from the same expand as an `expand_node` job.
      const target = resolveTarget(named, { boxes: false })
      if (target?.kind !== 'node') return missing()
      return say(turn.reply, [], { kind: 'expand', nodeId: target.node.id, mode: turn.mode ?? 'deeper' })
    }
    case 'compare': {
      const nodeNamed = (words: string | undefined) => {
        const t = words ? resolveTarget({ snapshot, query: words, history: [] }, { boxes: false }) : null
        return t?.kind === 'node' ? t.node : null
      }
      const a = nodeNamed(turn.query)
      const b = nodeNamed(turn.compareWith)
      // Only with both ends on the board; otherwise the chat answer is all there is.
      if (!a || !b || a.id === b.id) return say()
      const ops = compareOps(snapshot, a, b, turn.note, c.deps.newId ?? ((prefix) => `${prefix}-${randomUUID()}`))
      return say(turn.reply, [{ kind: 'highlight', nodeIds: [a.id, b.id] }], ops.length ? { kind: 'ops', ops } : null)
    }
    case 'quiz':
      return quizTurn(turn, c)
    case 'map_file': {
      if (!c.file || !c.read?.material) return say()
      // Merge choices only make sense next to a starter map; with none, the file's map is simply the map.
      const merge = starterBoxes(snapshot).length > 0
      const actions: MessageAction[] = merge ? [engineChips(MERGE_CHIPS, turn.choices), stored({ kind: 'upload', fileId: c.file.id, name: c.file.name })] : []
      return say(turn.reply, actions, { kind: 'file', ...c.read.material })
    }
    case 'merge':
      return mergeTurn(turn, c, say, missing)
  }
}

/** FR9: grades the waiting question, if any, then asks the next one or ends the quiz. */
function quizTurn(turn: FriendTurn, c: TurnContext): Acted {
  const { snapshot } = c.board
  const actions: MessageAction[] = []
  let base: Pick<QuizState, 'scope' | 'asked' | 'graded' | 'right'>
  // Naming a new subject instead of answering ("quiz me on box 2 instead") starts a new quiz; nothing is graded.
  const switched = turn.query !== undefined && !c.graded && turn.correct === undefined
  if (c.quiz && !switched) {
    // A tapped or lettered answer is graded here; the model only judges an answer in words.
    const correct = c.graded?.correct ?? turn.correct ?? null
    base = { scope: c.quiz.scope, asked: c.quiz.asked, graded: c.quiz.graded + (correct === null ? 0 : 1), right: c.quiz.right + (correct ? 1 : 0) }
    const nodeId = c.quiz.nodeId
    const status = correct !== null && nodeId && !c.trackingOff && snapshot.nodes.some((n) => n.id === nodeId) ? masteryAfter(c.progress?.[nodeId], correct) : null
    if (status && nodeId) actions.push({ kind: 'set_mastery', nodeId, status })
  } else {
    const target = resolveTarget({ snapshot, query: turn.query, selection: c.request.selection, history: c.history }, { boxes: true })
    base = { scope: quizScope(snapshot, target), asked: [], graded: 0, right: 0 }
  }
  const question = base.asked.length < QUIZ_MAX_QUESTIONS ? nextQuestion(snapshot, base, turn.question) : null
  if (!question) return { text: turn.reply, actions, work: null }
  actions.push({ kind: 'choices', options: question.options.map((o, i) => ({ id: `o${i + 1}`, label: chipLabel(o) })) }, stored(quizState(base, question)))
  return { text: `${turn.reply}\n\n${question.q}`, actions, work: null }
}

/** FR10: acts on the merge choice for the file map waiting for one. A tapped chip decides over the model's reading. */
async function mergeTurn(turn: FriendTurn, c: TurnContext, say: (text?: string, actions?: MessageAction[], work?: FriendWork | null) => Acted, missing: () => Acted): Promise<Acted> {
  if (!c.upload) return say()
  const { snapshot } = c.board
  const { fileId } = c.upload.upload
  const tapped = tappedChip(c.upload.message, c.request.message)
  const choice = (MERGE_CHOICES as readonly string[]).includes(tapped ?? '') ? (tapped as MergeChoice) : turn.merge
  // Once acted on, the upload stops waiting. A choice that could do nothing leaves it open, to pick again.
  const merged = stored({ kind: 'merged', fileId })
  switch (choice) {
    case 'keep':
      return say(turn.reply, [merged])
    case 'sources': {
      const pages = await filePages(fileId, c)
      const ops = pages ? attachSourcesOps(snapshot, fileId, pages) : []
      if (!ops.length) return missing()
      const nodeIds = ops.flatMap((o) => (o.op === 'update_node' ? [o.id] : [])).slice(0, MAX_HIGHLIGHT)
      return say(turn.reply, [{ kind: 'highlight', nodeIds }, merged], { kind: 'ops', ops })
    }
    case 'replace': {
      // Removing the starter map before the file's map is accepted would leave the user with neither.
      const replaced = fileMapOnBoard(snapshot, fileId) ? replaceOps(snapshot) : null
      return replaced ? say(turn.reply, [merged], { kind: 'ops', ops: replaced.ops, deleteWarning: replaced.warning }) : missing()
    }
    default:
      return say()
  }
}

/** Chips whose ids the engine acts on. The model's labels are used when it gave exactly one per chip, in the user's language. */
function engineChips(defaults: Readonly<Record<string, string>>, given: FriendTurn['choices']): StoredChoices {
  const ids = Object.keys(defaults)
  const labels = given?.options.length === ids.length ? given.options : ids.map((id) => defaults[id])
  return { kind: 'choices', options: ids.map((id, i) => ({ id, label: labels[i] })) }
}

interface Graded {
  picked: number
  correct: boolean
}

/** An answer that picks an option by its text, letter or number, graded against the stored key. */
function gradeByPick(quiz: QuizState, message: string): Graded | null {
  const picked = pickedOption(message, quiz.options, chipText)
  return picked === null ? null : { picked, correct: picked === quiz.answer }
}

/** Topic titles left in a quiz, as many as the model needs to pick the next question from. */
const MAX_TOPICS_LEFT = 10

function quizContext(snapshot: BoardSnapshot, quiz: QuizState, graded: Graded | null): QuizContext {
  const asked = new Set(quiz.asked)
  const titles = new Map(snapshot.nodes.map((n) => [n.id, n.title]))
  return {
    q: quiz.q,
    options: quiz.options,
    rightAnswer: quiz.options[quiz.answer] ?? '',
    userPicked: graded ? quiz.options[graded.picked] : null,
    correct: graded ? graded.correct : null,
    graded: quiz.graded,
    right: quiz.right,
    questionsLeft: Math.max(0, QUIZ_MAX_QUESTIONS - quiz.asked.length),
    topicsLeft: quiz.scope.filter((id) => !asked.has(id) && titles.has(id)).slice(0, MAX_TOPICS_LEFT).map((id) => clip(titles.get(id)!, TITLE_CHARS)),
  }
}

function uploadContext(snapshot: BoardSnapshot, upload: UploadState) {
  const starter = starterBoxes(snapshot)
  return {
    file: clip(upload.name, TITLE_CHARS),
    newMapOnBoard: fileMapOnBoard(snapshot, upload.fileId),
    starterMap: { boxes: starter.length, nodes: starter.reduce((sum, s) => sum + s.nodes.length, 0) },
  }
}

/** An attached file read for the outline, or why it can't be. */
type Read = { material: Omit<Extract<FriendWork, { kind: 'file' }>, 'kind'>; problem?: undefined } | { material?: undefined; problem: string }

/** Read before the model call, so a file that can't be read gets an answer in chat rather than a failed job. */
async function readAttached(file: AiFile, deps: FriendTurnDeps): Promise<Read> {
  try {
    const { material, shown, pages, warning, timedOut } = await fileMaterial(file, { signal: deps.signal, now: deps.now })
    return { material: { material, shown, pages, ...(warning ? { warning } : {}), ...(timedOut ? { timedOut } : {}) } }
  } catch (err) {
    if (err instanceof ExtractError) return { problem: err.message }
    throw err
  }
}

/** The pages of a file mapped earlier, for citing it; null when it is gone or can't be read now. */
async function filePages(fileId: Id, c: TurnContext): Promise<ExtractedPage[] | null> {
  try {
    const file = await c.deps.ports.files.get(c.caller, fileId)
    return (await extractText(file, { limits: { maxChars: MATERIAL_MAX_CHARS }, signal: c.deps.signal, now: c.deps.now })).pages
  } catch (err) {
    if (err instanceof ExtractError || err instanceof HttpError) return null
    throw err
  }
}

/**
 * Clarifying questions since the last proposal, counted from the stored messages. A new goal starts after one.
 * Only a message whose actions are all chips was a question: chips under a quiz, a pick or a file map are not.
 */
export function questionsAsked(history: readonly AiMessage[]): number {
  let asked = 0
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]
    if (m.role !== 'friend') continue
    if (m.batchId) break
    if (m.actions.length && m.actions.every((a) => a.kind === 'choices')) asked++
  }
  return asked
}

/** The first user message since the last proposal, which is usually the goal; else the message itself. */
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
  const notes = `${chips.length ? ` [chips: ${chips.join(' | ')}]` : ''}${m.batchId ? ' [made a proposal]' : ''}`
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
