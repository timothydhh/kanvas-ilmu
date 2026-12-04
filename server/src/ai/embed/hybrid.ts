import type { BoardSnapshot, Id } from '../../../../src/shared/types'
import { FIND_LIMITS } from '../friend/actions'
import { searchBoard, type BoardMatch, type MatchKind, type SearchOptions } from '../friend/search'
import { ModelError, usageOfError, type ModelUsage } from '../model'
import type { Embedder, Vector } from './embedder'
import { boardVectors, cosine, type EmbedOptions } from './vectors'

/**
 * Search by words and meaning together (C2.2): the keyword search from friend/search.ts, with embeddings
 * adding what words miss, such as synonyms and the same idea in another language ("photosynthesis" finds
 * "Fotosintesis"). Matches keep the `BoardMatch` shape, so find-and-point (`pointAt`) takes them as they are.
 */

export interface HybridMatch extends BoardMatch {
  /** Cosine similarity of the query and this node or box, when embeddings ran. */
  similarity?: number
  foundBy: 'keywords' | 'meaning' | 'both'
}

export interface HybridOptions extends SearchOptions, EmbedOptions {
  /** Below this cosine similarity, meaning adds nothing. Default 0.3, a first guess to tune with real vectors. */
  minSimilarity?: number
}

export interface HybridResult {
  /** Best first. */
  matches: HybridMatch[]
  /** `keywords` when there was no embedder, a blank query, or the provider failed (see `fallback`). */
  method: 'hybrid' | 'keywords'
  /** What the provider was paid for; null when nothing was sent. */
  usage: ModelUsage | null
  /** The provider's error when embeddings failed and the matches are keyword ones only. */
  fallback?: ModelError
}

/** How far meaning lifts a keyword hit toward 1. Small, so it breaks near-ties without reordering clear ones. */
const MEANING_LIFT = 0.1
/** The best a match by meaning alone can score: a perfect one still ranks below an exact title hit. */
const MEANING_ONLY_MAX = 0.6
/** Keyword candidates to blend from, more than the limit so meaning can lift one into it. */
const KEYWORD_POOL = 50

/**
 * Blending, with k the keyword score (0 for no keyword hit) and l the similarity above the floor scaled to 0..1:
 *
 *   score = max(k + MEANING_LIFT * l * (1 - k), MEANING_ONLY_MAX * l)
 *
 * Keyword hits keep priority: a hit that find-and-point would act on (FIND_LIMITS) ranks before every match
 * that isn't one, whatever its similarity, so embeddings never push a node the words clearly name off the top.
 * Below those, a strong match by meaning outranks a weak keyword hit. A match found mostly by meaning gets
 * `coverage` = l, so `pointAt` treats a close one as an answer and a loose one as a guess.
 */
export async function hybridSearch(snapshot: BoardSnapshot, query: string, embedder: Embedder | null, options: HybridOptions = {}): Promise<HybridResult> {
  const limit = Math.max(0, Math.floor(options.limit ?? 5))
  const minScore = options.minScore ?? 0.1
  const kinds = new Set<MatchKind>(options.kinds?.length ? options.kinds : ['node', 'cluster'])
  const keyword = searchBoard(snapshot, query, { kinds: [...kinds], minScore, limit: Math.max(limit, KEYWORD_POOL) })
  const keywordsOnly = (extra: Partial<HybridResult> = {}): HybridResult => ({
    matches: keyword.slice(0, limit).map((m) => ({ ...m, foundBy: 'keywords' as const })),
    method: 'keywords',
    usage: null,
    ...extra,
  })
  if (!embedder || !query.trim() || !limit) return keywordsOnly()

  let vectors
  try {
    vectors = await boardVectors(snapshot, embedder, { cache: options.cache, signal: options.signal, clusters: kinds.has('cluster'), extraTexts: [query] })
  } catch (err) {
    if (!(err instanceof ModelError)) throw err
    return keywordsOnly({ fallback: err, usage: usageOfError(err) ?? null })
  }

  const floor = options.minSimilarity ?? 0.3
  const q = vectors.extra[0]
  const similarity = new Map<Id, number>()
  const measure = (all: Map<Id, Vector>) => {
    for (const [id, v] of all) similarity.set(id, cosine(q, v))
  }
  if (kinds.has('node')) measure(vectors.nodes)
  measure(vectors.clusters)
  const lift = (s: number | undefined) => (s === undefined || s <= floor ? 0 : Math.min(1, (s - floor) / (1 - floor)))

  // `order` is the keyword rank, so equal scores keep the keyword search's finer tie-breaks.
  const strong: Ranked[] = []
  const rest: Ranked[] = []
  const seen = new Set<Id>()
  for (const [order, m] of keyword.entries()) {
    seen.add(m.id)
    const s = similarity.get(m.id)
    const l = lift(s)
    const byWords = m.score + MEANING_LIFT * l * (1 - m.score)
    const byMeaning = MEANING_ONLY_MAX * l
    const match: HybridMatch = {
      ...m,
      score: round(Math.max(byWords, byMeaning)),
      coverage: byMeaning > byWords ? round(Math.max(m.coverage, l)) : m.coverage,
      ...(s !== undefined ? { similarity: round(s) } : {}),
      foundBy: l > 0 ? 'both' : 'keywords',
    }
    const confident = m.score >= FIND_LIMITS.minScore && m.coverage >= FIND_LIMITS.minCoverage
    ;(confident ? strong : rest).push({ match, order })
  }

  const titles = new Map<Id, { kind: MatchKind; title: string }>()
  for (const n of snapshot.nodes) titles.set(n.id, { kind: 'node', title: n.title })
  for (const c of snapshot.clusters) titles.set(c.id, { kind: 'cluster', title: c.name })
  for (const [id, s] of similarity) {
    const l = lift(s)
    const entry = titles.get(id)
    if (seen.has(id) || !l || !entry) continue
    const score = round(MEANING_ONLY_MAX * l)
    if (score < minScore) continue
    rest.push({ match: { kind: entry.kind, id, title: entry.title, score, matchedIn: [], coverage: round(l), similarity: round(s), foundBy: 'meaning' }, order: Infinity })
  }

  strong.sort(byRank)
  rest.sort(byRank)
  // Scores stay in rank order, so `pointAt`'s ratios to the top match still hold.
  const cap = strong.length ? strong[strong.length - 1].match.score : 1
  const matches = [...strong.map((r) => r.match), ...rest.map(({ match: m }) => (m.score > cap ? { ...m, score: cap } : m))].slice(0, limit)
  return { matches, method: 'hybrid', usage: vectors.usage }
}

const round = (x: number) => Math.round(x * 1000) / 1000

interface Ranked {
  match: HybridMatch
  /** Rank in the keyword search; Infinity for a match by meaning alone. */
  order: number
}

/** Score, then keyword rank, then nodes before boxes, then id. */
function byRank(a: Ranked, b: Ranked): number {
  const x = a.match
  const y = b.match
  return y.score - x.score || a.order - b.order || (x.kind === y.kind ? 0 : x.kind === 'node' ? -1 : 1) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)
}
