import type { BoardSnapshot, GraphNode, Id } from '../../../../src/shared/types'
import { tokenize } from '../friend/search'

/**
 * Related nodes by shared words, for when embeddings are off or the provider failed: TF-IDF vectors compared
 * by cosine. Words on most nodes of the board count for little, so two nodes that share a rare term rank first.
 */

export interface RelatedNode {
  nodeId: Id
  /** Higher is closer. Cosine similarity, rounded to 3 places. */
  score: number
}

// Long words also count by their first letters, so "tokenize" meets "tokenization" and "persamaan" meets
// "persamaannya" without a stemmer for either language (the same idea as termMatch in friend/search.ts).
const STEM_CHARS = 5
const STEM_WEIGHT = 0.5
const TITLE_WEIGHT = 2

/** Weighted terms of a text: words, glued compounds ("tfidf"), and stems of long words. */
export function textFeatures(text: string, weight = 1, into = new Map<string, number>()): Map<string, number> {
  const { words, compounds } = tokenize(text)
  const add = (term: string, w: number) => into.set(term, (into.get(term) ?? 0) + w)
  for (const w of [...words, ...compounds]) {
    add(w, weight)
    if (w.length > STEM_CHARS) add(`${w.slice(0, STEM_CHARS)}~`, weight * STEM_WEIGHT)
  }
  return into
}

// Content can be 20,000 characters; its start says what the node is about, and keeps a big board cheap.
const CONTENT_CHARS = 2000

/** A node's terms. The title counts double: it names what the node is about. */
function nodeFeatures(n: GraphNode): Map<string, number> {
  const terms = textFeatures(n.title, TITLE_WEIGHT)
  for (const part of [n.type, n.takeaway, n.content?.slice(0, CONTENT_CHARS)]) if (part) textFeatures(part, 1, terms)
  return terms
}

/** Node ids an edge joins to this one, either way. Already related on the board, so not worth suggesting. */
export function linkedTo(snapshot: BoardSnapshot, nodeId: Id): Set<Id> {
  const linked = new Set<Id>()
  for (const e of snapshot.edges) {
    if (e.from === nodeId) linked.add(e.to)
    else if (e.to === nodeId) linked.add(e.from)
  }
  return linked
}

export interface KeywordRelatedOptions {
  /** Most nodes to return. Default 8. */
  limit?: number
  /** Drop nodes below this cosine similarity. Default 0.1. */
  minScore?: number
}

/** Other nodes ranked by shared words with `nodeId`, without itself or nodes already linked to it. Throws if the node isn't on the board. */
export function relatedByKeywords(snapshot: BoardSnapshot, nodeId: Id, options: KeywordRelatedOptions = {}): RelatedNode[] {
  const limit = Math.max(0, Math.floor(options.limit ?? 8))
  const minScore = options.minScore ?? 0.1
  if (!snapshot.nodes.some((n) => n.id === nodeId)) throw new Error(`node ${nodeId} is not on the board`)

  const features = new Map(snapshot.nodes.map((n) => [n.id, nodeFeatures(n)]))
  const df = new Map<string, number>()
  for (const terms of features.values()) for (const t of terms.keys()) df.set(t, (df.get(t) ?? 0) + 1)
  // A term on every node is worth almost nothing; one on a single node, the most.
  const n = snapshot.nodes.length
  const weighted = (terms: Map<string, number>) => {
    const v = new Map<string, number>()
    let norm = 0
    for (const [t, tf] of terms) {
      const w = tf * Math.log((n + 1) / (df.get(t) ?? 1))
      v.set(t, w)
      norm += w * w
    }
    return { v, norm: Math.sqrt(norm) }
  }

  const target = weighted(features.get(nodeId)!)
  if (!target.norm) return []
  const skip = linkedTo(snapshot, nodeId).add(nodeId)
  const scored: RelatedNode[] = []
  for (const [id, terms] of features) {
    if (skip.has(id)) continue
    const other = weighted(terms)
    if (!other.norm) continue
    let dot = 0
    for (const [t, w] of other.v) dot += w * (target.v.get(t) ?? 0)
    const score = dot / (target.norm * other.norm)
    if (score >= minScore) scored.push({ nodeId: id, score: Math.round(score * 1000) / 1000 })
  }
  return scored.sort(byScore).slice(0, limit)
}

/** Best first; ties by id, so the order is stable. */
export function byScore(a: RelatedNode, b: RelatedNode): number {
  return b.score - a.score || (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0)
}
