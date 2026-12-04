import type { AiJobRequest, AssistantRequest, ExpandMode } from '../../../../src/shared/ai'
import { LIMITS } from '../../../../src/shared/ops'
import type { BoardSnapshot, GraphNode, Id } from '../../../../src/shared/types'

/** The `chat` job's own limit on a message. A longer one is pasted material, so it becomes a map. */
export const CHAT_MESSAGE_LIMIT = 10_000
/** The longest term taken from a question; the term menu allows more, but a chat question is short. */
const TERM_LIMIT = 200

export interface Route {
  request: AiJobRequest
  /** Which rule matched, for the eval table and logs. */
  rule: 'file_on_empty_board' | 'url' | 'long_text' | 'expand' | 'explain' | 'outline' | 'chat'
}

// English and Indonesian, the two languages students write in.
const EXPAND = /\b(?:expand|more on|tell me more|go deeper|elaborate|break (?:it|this) down|jabarkan|perdalam|kembangkan|lebih (?:detail|dalam|lanjut))\b/i
const EXAMPLE = /\b(?:an? examples?|examples|contoh(?:nya)?)\b/i
const GIVE = /\b(?:give|show|add|beri(?:kan)?|kasih|tunjukkan)\b/i
const ANALOGY = /\b(?:analogy|eli5|like i'?m (?:five|5)|analogi|perumpamaan)\b/i
const EXPLAIN = /^\s*(?:(?:can|could) you\s+|please\s+|tolong\s+)?(?:explain|what(?:'s| is| are| does)|define|meaning of|jelaskan|apa itu|apa yang dimaksud(?: dengan)?|apa arti(?:nya)?|apa maksud(?:nya)?)\b\s*(.*)$/is
const PRONOUN = /^(?:this|that|it|these|ini|itu)$/i
/** "What's next?" asks Friend for a plan, not for a definition. */
const NOT_A_TERM = /^(?:next|now|left|up next|selanjutnya)\b/i
const OUTLINE_LINE = /^\s*(?:#{1,6}\s+\S|[-*+]\s+\S|\d+[.)]\s+\S)/
const HEADING = /^\s*#{1,6}\s+\S/
const LINK = /\bhttps?:\/\/[^\s<>"']+/gi
/** Words around a pasted link that ask for a map of it. */
const MAP_IT = /\b(?:map|mind ?map|summari[sz]e|notes|peta(?:kan)?|ringkas(?:kan)?|rangkum(?:kan)?|catatan)\b/i

/** The link in a message that is a link alone, or a link and a short request to map it. */
export function linkToMap(message: string): string | undefined {
  const links = message.match(LINK) ?? []
  if (links.length !== 1) return undefined
  const url = links[0].replace(/[.,;:!?)\]]+$/, '')
  const rest = message.replace(links[0], '').trim()
  if (rest && (rest.length > 120 || !MAP_IT.test(rest))) return undefined
  if (url.length > LIMITS.maxUrlLength) return undefined
  try {
    new URL(url)
  } catch {
    return undefined
  }
  return url
}

const normal = (s: string) => s.toLowerCase().replace(/^(?:the|a|an)\s+/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The term a question asks about: "What is the Calvin cycle?" gives "the Calvin cycle"; "explain this" gives nothing. */
export function questionTerm(message: string): string | null | undefined {
  const m = EXPLAIN.exec(message)
  if (!m) return undefined
  const term = m[1]
    .replace(/\s+(?:mean|means|stand for|artinya|maksudnya)\s*[?.!]*\s*$/i, '')
    .replace(/[\s?.!]+$/, '')
    .trim()
  if (NOT_A_TERM.test(term)) return undefined
  // "Explain this one" or "explain it more" is about the selected node.
  const words = term.split(/\s+/)
  return term && !words.some((w) => PRONOUN.test(w)) ? term.slice(0, TERM_LIMIT) : null
}

/** A pasted Markdown outline: at least three lines, nearly all of them headings, bullets or numbered items. */
export function isOutline(message: string): boolean {
  const lines = message.split('\n').filter((l) => l.trim())
  if (lines.length < 3) return false
  const outline = lines.filter((l) => OUTLINE_LINE.test(l)).length
  return outline >= lines.length * 0.8 && (lines.some((l) => HEADING.test(l)) || outline === lines.length)
}

function expandMode(message: string): ExpandMode {
  if (ANALOGY.test(message)) return 'analogy'
  if (EXAMPLE.test(message)) return 'example'
  return 'deeper'
}

/**
 * U11's routing rules, in order (see `AssistantRequest`). Anything they don't catch goes to Friend's `chat`
 * job, which picks its own tools, so no separate model call is needed to route.
 */
export function routeMessage(req: AssistantRequest, snapshot: BoardSnapshot, conversationId: Id | null): Route {
  const base = { boardId: req.boardId, baseVersion: req.baseVersion, ...(req.model ? { model: req.model } : {}) }
  const message = req.message.trim()
  const files = req.fileIds ?? []
  const empty = snapshot.nodes.length === 0 && snapshot.clusters.length === 0
  const selected = req.selection?.nodeIds ?? []
  const node: GraphNode | undefined = selected.length === 1 ? snapshot.nodes.find((n) => n.id === selected[0]) : undefined

  if (files.length && empty) return { rule: 'file_on_empty_board', request: { ...base, kind: 'generate_map', input: { kind: 'file', fileId: files[0] } } }
  const link = files.length ? undefined : linkToMap(message)
  if (link) return { rule: 'url', request: { ...base, kind: 'generate_map', input: { kind: 'url', url: link } } }
  if (!files.length && message.length > CHAT_MESSAGE_LIMIT) return { rule: 'long_text', request: { ...base, kind: 'generate_map', input: { kind: 'text', text: message } } }
  if (!files.length && isOutline(message)) return { rule: 'outline', request: { ...base, kind: 'import_markdown', markdown: message } }

  const expand = (mode: ExpandMode): Route => ({ rule: 'expand', request: { ...base, kind: 'expand_node', nodeId: node!.id, mode } })
  // An analogy or an example is asked for even when the words are "explain it with an analogy".
  if (node && !files.length && (ANALOGY.test(message) || (EXAMPLE.test(message) && GIVE.test(message)))) return expand(expandMode(message))
  const term = questionTerm(message)
  if (term !== undefined && !files.length) {
    // The selected node, or else a node titled exactly what the question asks about.
    const about = node ?? (term ? snapshot.nodes.find((n) => normal(n.title) === normal(term)) : undefined)
    if (about) return { rule: 'explain', request: { ...base, kind: 'explain_term', nodeId: about.id, term: term ?? about.title.slice(0, TERM_LIMIT), action: 'explain' } }
  }
  if (node && !files.length && EXPAND.test(message)) return expand('deeper')

  return {
    rule: 'chat',
    request: {
      ...base,
      kind: 'chat',
      conversationId,
      message: message.slice(0, CHAT_MESSAGE_LIMIT),
      ...(req.selection ? { selection: req.selection } : {}),
      ...(files.length ? { attachments: files.map((fileId) => ({ fileId })) } : {}),
    },
  }
}
