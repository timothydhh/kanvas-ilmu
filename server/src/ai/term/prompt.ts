import { z } from 'zod'
import type { AiJobRequest } from '../../../../src/shared/ai'
import type { BoardSnapshot, GraphNode } from '../../../../src/shared/types'
import { buildNodeContext } from '../context'
import { DRAFT_EDGE_LABELS, takeaway, title } from '../draft'
import type { ModelMessage } from '../model'
import { DATA_RULE } from '../prompts'

export type TermRequest = Extract<AiJobRequest, { kind: 'explain_term' }>

/** Room for `more`, which runs to a few short paragraphs. Longer output fails the schema and is asked for again. */
export const MAX_ANSWER_CHARS = 3_000
/** Cards the model may suggest. Only `related` keeps more than one; see `answer.ts`. */
export const MAX_CARDS = 3

/**
 * What the model returns for a term (LX10): the text for the brief, and cards worth keeping.
 * Flat, with no optional fields, so it converts as is to a strict structured output schema.
 */
export const TermAnswerSchema = z.strictObject({
  answer: z.string().trim().min(1).max(MAX_ANSWER_CHARS).describe('What the student reads in the brief. Plain text, no headings.'),
  cards: z
    .array(
      z.strictObject({
        title,
        takeaway: takeaway.describe('One sentence the student should remember.'),
        label: z.enum(DRAFT_EDGE_LABELS).describe('How the card relates to the node, read as "card <label> node".'),
      }),
    )
    .max(MAX_CARDS)
    .describe('Cards worth adding next to the node. Empty when nothing is worth keeping.'),
})
export type TermAnswer = z.infer<typeof TermAnswerSchema>

// The length and card rules live here, not in the user message, because the user message is data.
export const TERM_SYSTEM = [
  'You help a student who selected a term in the brief of one node of their concept map and picked an action from a menu. The message gives the action, the term, and the node with what is around it on the board: answer about the term as that node uses it.',
  'By action:',
  '- explain: what the term means here, in 2 to 4 sentences.',
  '- more: a deeper explanation in 2 or 3 short paragraphs: how it works, why it matters here, and a short example.',
  '- compare: how the term and the other term differ and how they relate, in 3 to 5 sentences.',
  "- ask: answer the student's question about the term in this node's context, in 2 to 5 sentences.",
  '- related: name 1 to 3 concepts closely related to the term that the board does not have yet, with one sentence each on how they relate.',
  'Write plain text without headings, in the language the node is written in.',
  'Cards: suggest the term as a card only when it is a concept worth its own card next to this node, with a short title, a one-sentence takeaway and the label that fits. For related, suggest the concepts you named instead. For every other action, suggest at most one card. Never suggest a title the message already lists. Leave cards empty when nothing is worth keeping.',
  DATA_RULE,
].join('\n')

/** Student text on one line and JSON-quoted, so it can't start a line that reads like one of ours or end its quote early. */
const quoted = (text: string) => JSON.stringify(text.replace(/\s+/g, ' ').trim())

/**
 * The action, the term and what goes with it, then the node's surroundings (C1.1 context builder).
 * `onBoard` names related nodes search already found, so `related` suggests something else.
 */
export function termMessages(snapshot: BoardSnapshot, node: GraphNode, request: TermRequest, onBoard: readonly string[] = []): ModelMessage[] {
  // A prepared job always has the node on its board; the fallback still describes the node if a caller passes a stale board.
  const context = buildNodeContext(snapshot, node.id) ?? buildNodeContext({ clusters: [], nodes: [node], edges: [] }, node.id)!
  const lines = [`Action: ${request.action}`, `Term: ${quoted(request.term)}`]
  if (request.action === 'compare' && request.compareWith) lines.push(`Compare with: ${quoted(request.compareWith)}`)
  if (request.action === 'ask' && request.question) lines.push(`Question: ${quoted(request.question)}`)
  if (onBoard.length) lines.push(`Related nodes already on the board: ${onBoard.map(quoted).join('; ')}`)
  return [{ role: 'user', content: `${lines.join('\n')}\n${context}` }]
}
