import type { BoardSnapshot, Id } from '../../../../src/shared/types'

/**
 * Keyword search over a board for the Friend's `search_board` tool (C1.12, Study Friend FR5).
 *
 * Language-neutral on purpose: boards are mostly Indonesian or English course material,
 * and a dictionary stemmer for either would mangle the other. Instead terms match by
 * exact token, shared prefix, or one typo, and the score rewards title hits, full
 * coverage and phrases. Embeddings come in phase 2 and will be blended in here.
 */

export type MatchKind = 'node' | 'cluster'

/** Where a query matched. `name` is a box's own name; `box` is the name of the box a node sits in. */
export type MatchField = 'title' | 'name' | 'takeaway' | 'type' | 'content' | 'box'

export interface BoardMatch {
  kind: MatchKind
  id: Id
  /** Node title or box name, as on the board. */
  title: string
  /** 0 to 1. An exact title match scores 1. */
  score: number
  /** Fields with at least one matching term, strongest first. */
  matchedIn: MatchField[]
  /** Share of the query's terms this match contains, weighted by how rare each term is on the board. 0 to 1. */
  coverage: number
}

export interface SearchOptions {
  /** Most matches to return. Default 5. */
  limit?: number
  /** Only these kinds. Default both. */
  kinds?: readonly MatchKind[]
  /** Drop matches scoring below this. Default 0.1. */
  minScore?: number
}

const FIELD_WEIGHT: Record<MatchField, number> = { title: 1, name: 1, takeaway: 0.55, type: 0.4, content: 0.35, box: 0.3 }
const FIELD_ORDER: readonly MatchField[] = ['title', 'name', 'takeaway', 'type', 'content', 'box']

// Short on purpose: only words that carry no topic in either language. Dropped from documents and queries.
const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'the', 'this', 'that', 'to', 'was', 'what', 'where', 'which', 'with',
  'ada', 'adalah', 'apa', 'dan', 'dari', 'dalam', 'dengan', 'di', 'dimana', 'ini', 'itu', 'ke', 'mana', 'pada', 'saya', 'aku', 'tentang', 'untuk', 'yang', 'atau',
])

// Words people use to ask for something rather than name it ("where's the bit about X"). Dropped from queries only,
// because a board may well have a node called "Notes".
const QUERY_FILLER = new Set([
  'find', 'show', 'see', 'open', 'go', 'take', 'about', 'thing', 'stuff', 'bit', 'part', 'node', 'nodes', 'card', 'note', 'notes', 'topic', 'you', 'we', 'our', 'mentioned', 'earlier', 'again', 'please',
  'cari', 'carikan', 'tunjukkan', 'tunjukin', 'lihat', 'buka', 'materi', 'bagian', 'catatan', 'simpul', 'topik', 'tadi', 'kamu', 'kita', 'tolong', 'dong', 'mau',
])

// A query that names a box ("the evaluation box", "bab relativitas") prefers box matches. These words are
// optional terms: they help when a title contains them ("Partikel dalam Kotak") and never count against a match.
const BOX_WORDS = new Set(['box', 'boxes', 'cluster', 'section', 'chapter', 'kotak', 'kelompok', 'bab'])

const FOLD: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ı: 'i' }

/** NFKD, no diacritics, lower case, and the few Latin letters that NFKD doesn't split. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[ßæœøłđı]/g, (c) => FOLD[c] ?? c)
    .replace(/['’`]/g, '') // "Newton's" is one word, not "newton" + "s"
}

/**
 * The names a node title answers to: the title, and for "Calvin cycle (light-independent reactions)" also the
 * part before the brackets and the part inside them.
 */
export function titleForms(title: string): string[] {
  const m = /^(.*\S)\s*\(([^()]+)\)\s*$/.exec(title.trim())
  return m ? [title.trim(), m[1].trim(), m[2].trim()] : [title.trim()]
}

interface Tokens {
  /** In reading order, stop words removed, so phrases still line up. */
  words: string[]
  /** Hyphenated or dotted words glued together ("TF-IDF" → "tfidf"), so "tfidf" finds them too. */
  compounds: string[]
}

export function tokenize(text: string): Tokens {
  const words: string[] = []
  const compounds: string[] = []
  for (const chunk of normalizeText(text).split(/\s+/)) {
    const parts = chunk.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
    for (const p of parts) if (!STOP_WORDS.has(p)) words.push(p)
    if (parts.length > 1) compounds.push(parts.join(''))
  }
  return { words, compounds }
}

// ---------------------------------------------------------------- index

interface Field {
  name: MatchField
  words: string[]
  /** Distinct words and compounds, for scoring. */
  vocab: Set<string>
}

interface Entry {
  kind: MatchKind
  id: Id
  title: string
  fields: Field[]
  /** Title or box name words without list numbering ("1. Basics" → ["basics"]). */
  titleWords: string[]
}

export interface SearchIndex {
  entries: Entry[]
  /** Every distinct word on the board → entries that contain it. */
  postings: Map<string, number[]>
}

const ENUMERATION = /^\s*\d+[.)]\s+/

function field(name: MatchField, text: string | undefined): Field | null {
  if (!text) return null
  const { words, compounds } = tokenize(text)
  if (!words.length && !compounds.length) return null
  return { name, words, vocab: new Set([...words, ...compounds]) }
}

/** Builds the search index for a board. `searchBoard` caches one per snapshot object. */
export function buildSearchIndex(snapshot: BoardSnapshot): SearchIndex {
  const boxNames = new Map(snapshot.clusters.map((c) => [c.id, c.name]))
  const entries: Entry[] = []
  for (const n of snapshot.nodes) {
    const quotes = (n.sources ?? []).flatMap((s) => (s.quote ? [s.quote] : []))
    const content = [n.content, ...quotes].filter(Boolean).join('\n')
    const fields = [
      field('title', n.title),
      field('takeaway', n.takeaway),
      field('type', n.type),
      field('content', content),
      field('box', n.clusterId === null ? undefined : boxNames.get(n.clusterId)?.replace(ENUMERATION, '')),
    ].filter((f): f is Field => f !== null)
    entries.push({ kind: 'node', id: n.id, title: n.title, fields, titleWords: tokenize(n.title).words })
  }
  for (const c of snapshot.clusters) {
    const name = c.name.replace(ENUMERATION, '')
    const f = field('name', name)
    entries.push({ kind: 'cluster', id: c.id, title: c.name, fields: f ? [f] : [], titleWords: tokenize(name).words })
  }

  const postings = new Map<string, number[]>()
  entries.forEach((e, i) => {
    const seen = new Set<string>()
    for (const f of e.fields) for (const w of f.vocab) seen.add(w)
    for (const w of seen) {
      const list = postings.get(w)
      if (list) list.push(i)
      else postings.set(w, [i])
    }
  })
  return { entries, postings }
}

// ---------------------------------------------------------------- term matching

const MIN_PREFIX = 3
const MIN_SHARED_PREFIX = 5
const MIN_TYPO_LENGTH = 5

/**
 * How well one query term matches one board word, 0 to 1. Exact beats prefix beats typo.
 * Prefixes stand in for stemming: "token" finds "tokenization", "persamaan" finds "persamaannya".
 */
export function termMatch(query: string, word: string): number {
  if (query === word) return 1
  const q = query.length
  const w = word.length
  // The query is the start of a longer word: someone typing part of it.
  if (q >= MIN_PREFIX && w > q && word.startsWith(query)) return 0.6 + 0.3 * (q / w)
  // The word is the start of a longer query: plural or suffixed query ("embeddings", "gelombangnya").
  if (w >= 4 && q > w && query.startsWith(word) && w / q >= 0.6) return 0.6 + 0.3 * (w / q)
  // Same stem, different ending: "tokenize" and "tokenization".
  const shared = sharedPrefix(query, word)
  if (shared >= MIN_SHARED_PREFIX && shared / Math.min(q, w) >= 0.75) return 0.55 + 0.3 * (shared / Math.max(q, w))
  if (q >= MIN_TYPO_LENGTH && w >= MIN_TYPO_LENGTH) {
    if (Math.abs(q - w) <= 1 && withinOneEdit(query, word)) return 0.65
    // A typo in a partial word: "embeding" for "embeddings".
    if (w > q + 1 && (withinOneEdit(query, word.slice(0, q)) || withinOneEdit(query, word.slice(0, q + 1)))) return 0.5
  }
  return 0
}

function sharedPrefix(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++
  return i
}

/** Optimal string alignment distance <= 1 (one insert, delete, substitution, or swap of neighbors). */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > 1) return false
  let i = 0
  while (i < la && i < lb && a[i] === b[i]) i++
  if (la === lb) {
    // One substitution, or two neighbors swapped.
    if (a.slice(i + 1) === b.slice(i + 1)) return true
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
  }
  // One insert or delete: skip a char in the longer one.
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1)
}

// ---------------------------------------------------------------- query

export interface ParsedQuery {
  /** Terms in order (duplicates kept for phrase checks), box words included. */
  terms: string[]
  /** Box words among the terms: they add to a match that has them and never count against one that doesn't. */
  optional: Set<string>
  /** The query named a box ("box", "kotak", "bab"). */
  wantsBox: boolean
}

export function parseQuery(query: string): ParsedQuery {
  const { words } = tokenize(query)
  const wantsBox = words.some((w) => BOX_WORDS.has(w))
  const terms = words.filter((w) => !QUERY_FILLER.has(w))
  const optional = new Set(terms.filter((w) => BOX_WORDS.has(w)))
  if (terms.some((t) => !optional.has(t))) return { terms, optional, wantsBox }
  // Only filler, box or stop words ("notes", "box", "the") still means something: search for it as typed.
  const fallback = terms.length ? terms : words.length ? words : normalizeText(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return { terms: fallback, optional: new Set(), wantsBox }
}

/** The words a query searches for, without box words. For "not found" replies. */
export function queryTerms(query: string): string[] {
  const { terms, optional } = parseQuery(query)
  return [...new Set(terms.filter((t) => !optional.has(t)))]
}

// ---------------------------------------------------------------- search

const indexCache = new WeakMap<BoardSnapshot, SearchIndex>()

function indexFor(snapshot: BoardSnapshot): SearchIndex {
  let index = indexCache.get(snapshot)
  if (!index) indexCache.set(snapshot, (index = buildSearchIndex(snapshot)))
  return index
}

/**
 * Ranked matches for a query. Snapshots are treated as immutable (every change makes
 * a new one through `applyOps`), so the index is cached per snapshot object.
 */
export function searchBoard(snapshot: BoardSnapshot, query: string, options: SearchOptions = {}): BoardMatch[] {
  return searchIndex(indexFor(snapshot), query, options)
}

export function searchIndex(index: SearchIndex, query: string, options: SearchOptions = {}): BoardMatch[] {
  const limit = Math.max(0, Math.floor(options.limit ?? 5))
  const minScore = options.minScore ?? 0.1
  const kinds = new Set<MatchKind>(options.kinds?.length ? options.kinds : ['node', 'cluster'])
  const parsed = parseQuery(query)
  const distinct = [...new Set(parsed.terms)]
  if (!distinct.length || !limit) return []

  // For each term: every board word it matches, and how well.
  const hits = distinct.map((t) => {
    const words = new Map<string, number>()
    for (const word of index.postings.keys()) {
      const q = termMatch(t, word)
      if (q > 0) words.set(word, q)
    }
    return words
  })

  // Entries with any hit, and how many entries each term hits (for rarity weights).
  const candidates = new Set<number>()
  const n = index.entries.length
  const terms: Term[] = distinct.map((text, t) => {
    const docs = new Set<number>()
    for (const word of hits[t].keys()) for (const i of index.postings.get(word) ?? []) docs.add(i)
    for (const i of docs) candidates.add(i)
    // Rare terms count more: a word on every node says little about which one is meant.
    const weight = 0.5 + (0.5 * Math.log((n + 1) / (docs.size + 1))) / Math.log(n + 1)
    return { text, optional: parsed.optional.has(text), hits: hits[t], weight }
  })

  const scored: (BoardMatch & { rank: number[] })[] = []
  for (const i of candidates) {
    const entry = index.entries[i]
    if (!kinds.has(entry.kind)) continue
    const m = scoreEntry(entry, terms, parsed.terms)
    const score = parsed.wantsBox && entry.kind === 'cluster' ? Math.min(1, m.score + 0.15) : m.score
    if (score < minScore) continue
    scored.push({
      kind: entry.kind,
      id: entry.id,
      title: entry.title,
      score: Math.round(score * 1000) / 1000,
      matchedIn: m.matchedIn,
      coverage: Math.round(m.coverage * 1000) / 1000,
      // Tie-breaks, in order: title hits, shorter titles, nodes before boxes, then id.
      rank: [score, m.titleCoverage, -entry.titleWords.length, entry.kind === 'node' ? 1 : 0],
    })
  }

  scored.sort((a, b) => {
    for (let k = 0; k < a.rank.length; k++) {
      const d = b.rank[k] - a.rank[k]
      if (Math.abs(d) > 1e-9) return d
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  return scored.slice(0, limit).map(({ rank: _rank, ...match }) => match)
}

interface Term {
  text: string
  optional: boolean
  /** Board words this term matches → match quality. */
  hits: Map<string, number>
  weight: number
}

interface EntryScore {
  score: number
  coverage: number
  titleCoverage: number
  matchedIn: MatchField[]
}

// Score = 0.72 * weighted field hits + 0.12 * title coverage + 0.08 * phrase + 0.08 when every term is found.
// An exact title gets all four, so it scores 1.
function scoreEntry(entry: Entry, terms: Term[], ordered: string[]): EntryScore {
  const matched = new Set<MatchField>()
  let raw = 0
  let required = 0
  let covered = 0
  let allTerms = true
  for (const term of terms) {
    let best = 0
    let quality = 0
    for (const f of entry.fields) {
      let q = 0
      for (const w of f.vocab) {
        const v = term.hits.get(w)
        if (v !== undefined && v > q) q = v
      }
      if (q > 0) matched.add(f.name)
      quality = Math.max(quality, q)
      best = Math.max(best, q * FIELD_WEIGHT[f.name])
    }
    raw += term.weight * best
    if (term.optional) continue
    required += term.weight
    // A typo or partial hit only half counts as having the term.
    covered += term.weight * quality
    if (!quality) allTerms = false
  }

  // How much of the title the query accounts for: "Transformer" beats "Transformer Training Tricks".
  let titleCoverage = 0
  let exactTitle = false
  if (entry.titleWords.length) {
    let sum = 0
    for (const w of entry.titleWords) {
      let q = 0
      for (const term of terms) q = Math.max(q, term.hits.get(w) ?? 0)
      sum += q
    }
    titleCoverage = sum / entry.titleWords.length
    const titleSet = new Set(entry.titleWords)
    const texts = new Set(terms.map((t) => t.text))
    exactTitle = entry.titleWords.every((w) => texts.has(w)) && terms.every((t) => t.optional || titleSet.has(t.text))
  }

  let phrase = exactTitle ? 1 : 0
  if (!phrase && ordered.length > 1) {
    const slots = ordered.map((text) => terms.find((t) => t.text === text)?.hits ?? new Map<string, number>())
    for (const f of entry.fields) {
      if (hasPhrase(f.words, slots)) phrase = Math.max(phrase, f.name === 'title' || f.name === 'name' ? 0.75 : 0.4)
    }
  }

  const base = required ? Math.min(1, raw / required) : 0
  const score = 0.72 * base + 0.12 * titleCoverage + 0.08 * phrase + (allTerms ? 0.08 : 0)
  return {
    score: Math.min(1, score),
    coverage: required ? covered / required : 0,
    titleCoverage,
    matchedIn: FIELD_ORDER.filter((f) => matched.has(f)),
  }
}

/** The query terms appear next to each other, in order, somewhere in the field. */
function hasPhrase(words: string[], slots: Map<string, number>[]): boolean {
  for (let start = 0; start + slots.length <= words.length; start++) {
    if (slots.every((hits, k) => hits.has(words[start + k]))) return true
  }
  return false
}
