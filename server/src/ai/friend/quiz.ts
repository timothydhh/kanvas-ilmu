import type { BoardSnapshot, GraphNode, Id, MasteryStatus, QuizItem } from '../../../../src/shared/types'
import { studyOrder } from './path'
import type { QuizState } from './state'
import { bestNodeAmong, type Target } from './targets'

/**
 * Quiz in chat (Study Friend FR9, LX K2): one multiple-choice question at a time, graded on the next turn.
 * A node's own quiz questions (`fields.quiz`) come first; otherwise the model writes one. The answer key
 * stays on the server, in the message's `friend_state`.
 */

/** Questions in one quiz, so it ends on its own. */
export const QUIZ_MAX_QUESTIONS = 5
/** Most nodes one quiz covers, in path order. */
export const QUIZ_MAX_SCOPE = 40

/** A question as the model writes it. */
export interface ModelQuestion {
  about: string
  q: string
  options: string[]
  answer: number
}

export interface QuizQuestion {
  /** The node it tests, whose mastery the answer updates; null for a question about nothing on the board. */
  nodeId: Id | null
  q: string
  options: string[]
  answer: number
}

/** The nodes a quiz covers, in path order: the target's, or the whole map's when nothing is named. */
export function quizScope(snapshot: BoardSnapshot, target: Target | null): Id[] {
  const order = studyOrder(snapshot)
  const inScope =
    target?.kind === 'node'
      ? (n: GraphNode) => n.id === target.node.id
      : target?.kind === 'box'
        ? (n: GraphNode) => n.clusterId === target.box.id
        : target?.kind === 'nodes'
          ? (n: GraphNode) => target.nodes.some((t) => t.id === n.id)
          : () => true
  return order.filter(inScope).slice(0, QUIZ_MAX_SCOPE).map((n) => n.id)
}

/**
 * The next question, or null to end the quiz. The model decides whether there is one; the engine decides what it
 * asks. It tests the node the model wrote about when that node is in the quiz, or the only node in it; a node's own
 * quiz question replaces the model's while the node has one left. A model question about nothing in the quiz still
 * gets asked, but its answer updates no mastery.
 */
export function nextQuestion(snapshot: BoardSnapshot, quiz: { scope: readonly Id[]; asked: readonly (Id | null)[] }, written: ModelQuestion | undefined): QuizQuestion | null {
  if (!written) return null
  const nodes = new Map(snapshot.nodes.map((n) => [n.id, n]))
  const scope = quiz.scope.flatMap((id) => nodes.get(id) ?? [])
  const node = bestNodeAmong(scope, written.about) ?? (scope.length === 1 ? scope[0] : null)
  const own = node ? ownQuestion(node, quiz.asked.filter((id) => id === node.id).length) : null
  if (own && node) return { nodeId: node.id, q: own.q, options: own.options, answer: own.answer }
  if (written.answer >= written.options.length) return null
  return { nodeId: node?.id ?? null, q: written.q, options: written.options, answer: written.answer }
}

/** The node's quiz question after the `used` it already asked in this quiz, if it is well formed. */
function ownQuestion(node: GraphNode, used: number): QuizItem | null {
  const item = node.fields?.quiz?.[used]
  return item && item.options.length >= 2 && item.answer >= 0 && item.answer < item.options.length ? item : null
}

const LETTERS = 'abcdefghij'

/**
 * Which option the answer picks: its text (as a chip tap sends it), its letter or its number. Null when the
 * message is none of these, and the model judges it instead.
 */
export function pickedOption(message: string, options: readonly string[], fold: (s: string) => string): number | null {
  const said = fold(message)
  const byText = options.findIndex((o) => fold(o) === said || fold(chipLabel(o)) === said)
  if (byText >= 0) return byText
  const mark = /^\(?([a-j]|\d{1,2})[).:]?$/.exec(said)?.[1]
  if (!mark) return null
  const i = /\d/.test(mark) ? Number(mark) - 1 : LETTERS.indexOf(mark)
  return i >= 0 && i < options.length ? i : null
}

/** Most characters on an answer chip. A longer option is cut, and a tap on it still counts. */
export const CHIP_CHARS = 60
export const chipLabel = (option: string) => (option.length > CHIP_CHARS ? `${option.slice(0, CHIP_CHARS - 1)}…` : option)

/**
 * The mastery an answer leads to, or null when it stays the same (LX K2). A right answer is understood; a wrong
 * one is "needs review" for something understood before, and learning otherwise.
 */
export function masteryAfter(current: MasteryStatus | undefined, correct: boolean): MasteryStatus | null {
  const now = current ?? 'new'
  const next: MasteryStatus = correct ? 'mastered' : now === 'mastered' || now === 'review' ? 'review' : 'learning'
  return next === now ? null : next
}

/** The quiz state the question is stored with. */
export function quizState(prev: Pick<QuizState, 'scope' | 'asked' | 'graded' | 'right'>, question: QuizQuestion): QuizState {
  return { kind: 'quiz', scope: [...prev.scope], asked: [...prev.asked, question.nodeId], graded: prev.graded, right: prev.right, ...question }
}
