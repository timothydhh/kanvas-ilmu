/** Global search (D7): pure matching and ranking over project names and node text. No React, no API. */
import type { BoardSnapshot, Id } from '../shared/types'

export interface SearchDoc {
  kind: 'project' | 'node'
  projectId: Id
  projectName: string
  /** The board to open; for a project hit, its first board. */
  boardId: Id
  /** Set for node hits: where to jump. */
  nodeId?: Id
  title: string
  /** Extra searchable text (takeaway, content), shown as a snippet when it is what matched. */
  body: string
}

export interface SearchHit {
  doc: SearchDoc
  score: number
  /** Where the match is, for highlighting: 'title' or 'body', with a short text and the matched span in it. */
  where: 'title' | 'body'
  text: string
  start: number
  length: number
}

export interface IndexedBoard {
  projectId: Id
  projectName: string
  boardId: Id
  snapshot: BoardSnapshot
}

/** Project names first, then every node, for the boards that are loaded. */
export function buildDocs(projects: readonly { id: Id; name: string }[], boards: readonly IndexedBoard[]): SearchDoc[] {
  const firstBoard = new Map<Id, Id>()
  for (const b of boards) if (!firstBoard.has(b.projectId)) firstBoard.set(b.projectId, b.boardId)
  const docs: SearchDoc[] = []
  for (const p of projects) {
    const boardId = firstBoard.get(p.id)
    if (boardId) docs.push({ kind: 'project', projectId: p.id, projectName: p.name, boardId, title: p.name, body: '' })
  }
  for (const b of boards) {
    for (const n of b.snapshot.nodes) {
      docs.push({
        kind: 'node', projectId: b.projectId, projectName: b.projectName, boardId: b.boardId, nodeId: n.id,
        title: n.title, body: [n.type, n.takeaway, n.content].filter(Boolean).join(' · '),
      })
    }
  }
  return docs
}

const norm = (s: string) => s.toLocaleLowerCase()

/** Words of the query; every word must appear (in any order) for a doc to match. */
export function tokens(query: string): string[] {
  return norm(query).split(/\s+/).filter(Boolean)
}

/** How well `haystack` matches every token: 3 = starts with the first token, 2 = a word starts with it, 1 = contains. 0 = no. */
function rank(haystack: string, words: string[]): number {
  const h = norm(haystack)
  if (!words.every((w) => h.includes(w))) return 0
  if (h.startsWith(words[0])) return 3
  if (new RegExp(`(^|[^\\p{L}\\p{N}])${words[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(h)) return 2
  return 1
}

const escapeRegExp = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Where the first word matches, as an index into the ORIGINAL text. Matching case-insensitively on the original
 * (not on a lowercased copy) keeps the index right for characters whose lowercase form has a different length,
 * like Turkish İ, which lowercases to two code units.
 */
function span(text: string, words: string[]): { start: number; length: number } {
  const m = new RegExp(escapeRegExp(words[0]), 'iu').exec(text)
  return m ? { start: m.index, length: m[0].length } : { start: 0, length: 0 }
}

/** A short window of `text` around the match, with an ellipsis where it was cut. */
export function snippet(text: string, start: number, width = 90): { text: string; start: number } {
  if (text.length <= width) return { text, start }
  const from = Math.max(0, Math.min(start - 24, text.length - width))
  const cut = text.slice(from, from + width)
  const lead = from > 0 ? '…' : ''
  return { text: lead + cut + (from + width < text.length ? '…' : ''), start: start - from + lead.length }
}

/**
 * Best matches first: a title match beats a body match, a prefix beats a word start beats a substring,
 * and at equal rank a project beats a node. Returns at most `limit`.
 */
export function search(docs: readonly SearchDoc[], query: string, limit = 20): SearchHit[] {
  const words = tokens(query)
  if (!words.length) return []
  const hits: SearchHit[] = []
  for (const doc of docs) {
    const t = rank(doc.title, words)
    if (t) {
      const m = span(doc.title, words)
      hits.push({ doc, score: 10 + t * 2 + (doc.kind === 'project' ? 1 : 0), where: 'title', text: doc.title, start: m.start, length: m.length })
      continue
    }
    // The words can be split across title and body ("tokenization stop"): match on both together.
    const body = doc.body && rank(doc.body, words)
    if (body) {
      const m = span(doc.body, words)
      const s = snippet(doc.body, m.start)
      hits.push({ doc, score: body, where: 'body', text: s.text, start: s.start, length: m.length })
    } else if (doc.body && words.every((w) => norm(`${doc.title} ${doc.body}`).includes(w))) {
      hits.push({ doc, score: 1, where: 'title', text: doc.title, start: 0, length: 0 })
    }
  }
  return hits.sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title)).slice(0, limit)
}
