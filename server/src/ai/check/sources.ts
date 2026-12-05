import type { AiCitation } from '../../../../src/shared/ai'
import type { BoardSnapshot, Id } from '../../../../src/shared/types'
import type { FriendIntent } from '../friend/prompt'
import { normalizeText, searchBoard, titleForms } from '../friend/search'

/** Most nodes one answer cites; each may bring its pages along. */
export const MAX_CITED_NODES = 4
/** Most chips under one answer. */
export const MAX_CITATIONS = 8

/** Turns that state facts, so their answer gets sources. A question, a quiz or a pointer doesn't. */
export const ANSWER_INTENTS: ReadonlySet<FriendIntent> = new Set(['answer', 'expand', 'compare'])

export interface AnswerBasis {
  snapshot: BoardSnapshot
  message: string
  reply: string
  /** Nodes the answer is about: the selection, and the nodes the turn points at or expands. */
  about: readonly Id[]
  /** A file attached to the message that Friend could read. */
  fileId?: Id
}

/**
 * What a Friend answer rests on (U14): the nodes it is about, each followed by the file pages it cites, then an
 * attached file. A node the question matches counts only when the answer names it (its title, or the part before or
 * inside the title's brackets), so a passing match isn't cited.
 * Empty means general knowledge.
 */
export function answerSources(b: AnswerBasis): AiCitation[] {
  const reply = ` ${words(b.reply)} `
  const named = searchBoard(b.snapshot, b.message, { kinds: ['node'], limit: 5, minScore: 0.5 })
    .filter((m) => titleForms(m.title).some((f) => words(f).length > 2 && reply.includes(` ${words(f)} `)))
    .map((m) => m.id)
  const nodes = [...new Set([...b.about, ...named])].flatMap((id) => b.snapshot.nodes.filter((n) => n.id === id)).slice(0, MAX_CITED_NODES)

  const out: AiCitation[] = []
  const seen = new Set<string>()
  const add = (key: string, c: AiCitation) => {
    if (seen.has(key) || out.length >= MAX_CITATIONS) return
    seen.add(key)
    out.push(c)
  }
  for (const n of nodes) {
    add(`node:${n.id}`, { kind: 'node', nodeId: n.id })
    for (const s of n.sources ?? []) {
      if ((s.kind ?? 'file') !== 'file') continue
      add(`file:${s.fileId}:${s.page ?? ''}`, { kind: 'file', fileId: s.fileId, ...(s.page ? { page: s.page } : {}), ...(s.quote ? { quote: s.quote } : {}) })
    }
  }
  if (b.fileId && !out.some((c) => c.kind === 'file' && c.fileId === b.fileId)) add(`file:${b.fileId}:`, { kind: 'file', fileId: b.fileId })
  return out
}

const words = (text: string) => normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
