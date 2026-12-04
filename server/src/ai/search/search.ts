import type { SearchHit, SearchRequest, SearchResponse } from '../../../../src/shared/ai'
import type { BoardSnapshot, Id } from '../../../../src/shared/types'
import type { Embedder } from '../embed/embedder'
import { hybridSearch } from '../embed/hybrid'
import type { EmbeddingCache } from '../embed/vectors'
import { normalizeText, queryTerms, tokenize } from '../friend/search'
import type { FileChunk } from '../ports'
import type { WebHit, WebSearch } from './wikipedia'

/** Most hits in an answer. */
export const MAX_RESULTS = 12
/** A course hit this good covers the query, so the web isn't asked. */
export const COVERED = 0.5
const BOARD_HITS = 8
const FILE_HITS = 5
/** Files a search reads, so a board citing many files still answers quickly. */
const MAX_FILES = 8
const SNIPPET_CHARS = 240
/** File hits rank a little below a board node with the same words: the node is the student's own summary. */
const FILE_WEIGHT = 0.9
/** Web hits are scored by rank alone, and stay below COVERED. */
const WEB_CONFIDENCE = [0.45, 0.4, 0.35]

export interface SearchDeps {
  /** Null: board hits by words only. */
  embedder: Embedder | null
  cache?: EmbeddingCache
  /** A file's stored chunks; none when it has none or can't be read. Never throws. */
  chunksOf: (fileId: Id) => Promise<FileChunk[]>
  /** Null: no web. */
  web: WebSearch | null
  signal: AbortSignal
  logError: (message: string, err: unknown) => void
}

/** U13: the board, then the files its nodes cite, then the web when neither covers the query. */
export async function search(request: SearchRequest, snapshot: BoardSnapshot | null, d: SearchDeps): Promise<SearchResponse> {
  const query = request.query.trim()
  const board = snapshot ? scoped(snapshot, request.scope) : null
  const nodes = board ? await boardHits(board, query, d) : []
  const pages = board ? await pageHits(board, query, d.chunksOf) : []
  // A page whose citing node covers the query too comes right after that node: the node is what the student made.
  const covering = new Map(nodes.flatMap((h) => (h.confidence >= COVERED ? [[h.nodeId, h.confidence] as const] : [])))
  const rank = (p: PageHit) => (p.citedBy && covering.has(p.citedBy) ? Math.min(p.hit.confidence, covering.get(p.citedBy)! - 1e-6) : p.hit.confidence)
  const course = [...nodes.map((hit) => ({ hit, rank: hit.confidence })), ...pages.map((p) => ({ hit: p.hit, rank: rank(p) }))]
    .sort((a, b) => b.rank - a.rank)
    .map((r) => r.hit)

  let web: SearchHit[] = []
  if (d.web && !course.some((h) => h.confidence >= COVERED)) {
    try {
      web = webHits(await d.web(query, d.signal))
    } catch (err) {
      if (d.signal.aborted) throw err
      d.logError('search: the web lookup failed', err)
    }
  }
  return { results: [...course.slice(0, MAX_RESULTS - web.length), ...web] }
}

/** The part of the board a scope chip picks: one box, or one node and the nodes linked to it. */
export function scoped(snapshot: BoardSnapshot, scope: SearchRequest['scope']): BoardSnapshot {
  if (!scope) return snapshot
  const keep =
    'clusterId' in scope
      ? new Set(snapshot.nodes.filter((n) => n.clusterId === scope.clusterId).map((n) => n.id))
      : new Set(snapshot.nodes.some((n) => n.id === scope.nodeId) ? [scope.nodeId, ...snapshot.edges.flatMap((e) => (e.from === scope.nodeId ? [e.to] : e.to === scope.nodeId ? [e.from] : []))] : [])
  return {
    clusters: snapshot.clusters.filter((c) => 'clusterId' in scope && c.id === scope.clusterId),
    nodes: snapshot.nodes.filter((n) => keep.has(n.id)),
    edges: snapshot.edges.filter((e) => keep.has(e.from) && keep.has(e.to)),
  }
}

async function boardHits(snapshot: BoardSnapshot, query: string, d: SearchDeps): Promise<SearchHit[]> {
  const { matches, fallback } = await hybridSearch(snapshot, query, d.embedder, { kinds: ['node'], limit: BOARD_HITS, minScore: 0.2, cache: d.cache, signal: d.signal })
  if (fallback) d.logError('search: embeddings failed, matched by words', fallback)
  return matches.flatMap((m) => {
    const node = snapshot.nodes.find((n) => n.id === m.id)
    if (!node) return []
    return [{ nodeId: node.id, title: node.title, snippet: clip(node.takeaway || node.content || ''), source: 'board' as const, confidence: round(m.score) }]
  })
}

/** Pages of the files the board's nodes cite that have the query's words, best first, one hit per page. */
export async function fileHits(snapshot: BoardSnapshot, query: string, chunksOf: (fileId: Id) => Promise<FileChunk[]>): Promise<SearchHit[]> {
  return (await pageHits(snapshot, query, chunksOf)).map((p) => p.hit)
}

/** A page hit and the node that cites it, if any. */
interface PageHit {
  hit: SearchHit
  citedBy?: Id
}

async function pageHits(snapshot: BoardSnapshot, query: string, chunksOf: (fileId: Id) => Promise<FileChunk[]>): Promise<PageHit[]> {
  const terms = queryTerms(query)
  if (!terms.length) return []
  const cites = snapshot.nodes.flatMap((n) => (n.sources ?? []).filter((s) => (s.kind ?? 'file') === 'file').map((s) => ({ node: n, fileId: s.fileId, page: s.page })))
  const files = [...new Set(cites.map((c) => c.fileId))].slice(0, MAX_FILES)
  const stored = await Promise.all(files.map(chunksOf))

  const best = new Map<string, PageHit>()
  files.forEach((fileId, f) => {
    for (const chunk of stored[f]) {
      const words = new Set(tokenize(chunk.text).words)
      const found = terms.filter((t) => words.has(t))
      if (!found.length) continue
      const confidence = round((FILE_WEIGHT * found.length) / terms.length)
      const key = `${fileId}:${chunk.page ?? ''}`
      if ((best.get(key)?.hit.confidence ?? 0) >= confidence) continue
      // The title is the node that cites this page, so the hit says what the page is about.
      const citing = cites.find((c) => c.fileId === fileId && c.page === (chunk.page ?? undefined)) ?? cites.find((c) => c.fileId === fileId && c.page === undefined)
      const title = citing?.node.title ?? (chunk.page ? `Page ${chunk.page}` : 'Your file')
      const hit: SearchHit = { title, snippet: around(chunk.text, found), source: 'file', fileId, ...(chunk.page ? { page: chunk.page } : {}), confidence }
      best.set(key, { hit, ...(citing ? { citedBy: citing.node.id } : {}) })
    }
  })
  return [...best.values()].sort((a, b) => b.hit.confidence - a.hit.confidence).slice(0, FILE_HITS)
}

export function webHits(hits: readonly WebHit[]): SearchHit[] {
  return hits.slice(0, WEB_CONFIDENCE.length).map((h, i) => ({ title: h.title, snippet: h.snippet, source: 'web', url: h.url, confidence: WEB_CONFIDENCE[i] }))
}

/** About SNIPPET_CHARS of `text` around the first word found, cut at spaces. */
export function around(text: string, found: readonly string[]): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= SNIPPET_CHARS) return flat
  // Normalizing keeps most text the same length, so an index in it is close enough for a snippet.
  const lower = normalizeText(flat)
  const at = Math.max(0, Math.min(...found.map((w) => lower.indexOf(w)).filter((i) => i >= 0), flat.length))
  let start = Math.max(0, at - 80)
  let end = Math.min(flat.length, start + SNIPPET_CHARS)
  start = Math.max(0, end - SNIPPET_CHARS)
  if (start > 0) start = flat.indexOf(' ', start) + 1 || start
  if (end < flat.length) end = flat.lastIndexOf(' ', end) > start ? flat.lastIndexOf(' ', end) : end
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}

const clip = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > SNIPPET_CHARS ? `${flat.slice(0, SNIPPET_CHARS - 1)}…` : flat
}
const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 100) / 100
