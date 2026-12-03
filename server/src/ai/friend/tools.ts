import { z } from 'zod'
import type { FriendAction } from '../../../../src/shared/ai'
import type { BoardSnapshot, Id } from '../../../../src/shared/types'
import { describeIssues } from '../jobSchema'
import { findAndPoint, type FindResult } from './actions'
import { searchBoard, type BoardMatch, type MatchField, type MatchKind } from './search'

/**
 * A tool the Friend model can call, without any provider's types. Adapters turn
 * `inputSchema` into their own tool format with `z.toJSONSchema`.
 */
export interface FriendToolDefinition<I> {
  name: string
  description: string
  inputSchema: z.ZodType<I>
}

export const SearchBoardInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(500),
  limit: z.number().int().min(1).max(10).optional(),
  kinds: z.array(z.enum(['node', 'cluster'])).min(1).max(2).optional(),
})

export type SearchBoardInput = z.infer<typeof SearchBoardInputSchema>

export const searchBoardTool: FriendToolDefinition<SearchBoardInput> = {
  name: 'search_board',
  description: [
    'Find nodes and boxes on the board the user is looking at, and point at them: the camera flies to the best match, or several matches glow.',
    'Use it when the user asks where something is, wants to go to something, or asks for the path between two topics ("from tokenization to attention", "dari X ke Y").',
    'Pass the key words in the language the user wrote in. It matches titles, takeaways, content and box names, and tolerates small typos.',
    'Returns status found, several, path or not_found, with the ranked matches. On not_found, say it is not on the map yet and offer to add it.',
  ].join(' '),
  inputSchema: SearchBoardInputSchema,
}

/** One match as the model sees it. Short keys and rounded scores keep the result cheap. */
export interface ToolMatch {
  kind: MatchKind
  id: Id
  title: string
  /** The box a node sits in. */
  box?: string
  score: number
  in: MatchField[]
}

export interface SearchBoardOutput {
  status: FindResult['status']
  /** Ranked matches, best first. */
  matches: ToolMatch[]
  /** What the user already sees (sent as an `action` event), or null. */
  action: FriendAction | null
  /** Close candidates to offer as chips, when the best match is not clearly ahead. */
  choices?: { kind: MatchKind; id: Id }[]
  /** For `path`: the highlighted nodes, in order. */
  path?: { id: Id; title: string }[]
  /** For `path`: false when no prerequisite chain joins the two ends, so only they glow. */
  connected?: boolean
  /** For `not_found`: the words searched for, to name in the reply. */
  terms?: string[]
}

export type SearchBoardRun = { ok: true; output: SearchBoardOutput; action: FriendAction | null } | { ok: false; error: string }

const MAX_TITLE = 120
const clip = (s: string) => (s.length > MAX_TITLE ? `${s.slice(0, MAX_TITLE - 3)}...` : s)

/** Runs `search_board` for the model. Bad input comes back as an error for the model to fix, never a throw. */
export function runSearchBoard(snapshot: BoardSnapshot, input: unknown): SearchBoardRun {
  const parsed = SearchBoardInputSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: `Invalid search_board input: ${describeIssues(parsed.error)}` }
  const { query, limit = 5, kinds } = parsed.data

  const result = findAndPoint(snapshot, query, kinds ? { kinds } : {})
  const boxNames = new Map(snapshot.clusters.map((c) => [c.id, c.name]))
  const nodes = new Map(snapshot.nodes.map((n) => [n.id, n]))
  const toolMatch = (m: BoardMatch): ToolMatch => {
    const clusterId = m.kind === 'node' ? nodes.get(m.id)?.clusterId : null
    const box = clusterId ? boxNames.get(clusterId) : undefined
    return { kind: m.kind, id: m.id, title: clip(m.title), ...(box ? { box: clip(box) } : {}), score: Math.round(m.score * 100) / 100, in: m.matchedIn }
  }

  const output: SearchBoardOutput = { status: result.status, matches: [], action: result.action }
  switch (result.status) {
    case 'path':
      output.matches = [result.from, result.to].map(toolMatch)
      output.path = result.action.nodeIds.map((id) => ({ id, title: clip(nodes.get(id)?.title ?? id) }))
      output.connected = result.connected
      break
    case 'not_found':
      output.matches = result.closest.slice(0, limit).map(toolMatch)
      output.terms = result.terms
      break
    default:
      output.matches = searchBoard(snapshot, query, { limit, ...(kinds ? { kinds } : {}) }).map(toolMatch)
      if (result.choices.length) output.choices = result.choices.map((m) => ({ kind: m.kind, id: m.id }))
  }
  return { ok: true, output, action: result.action }
}
