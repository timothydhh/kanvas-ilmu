import type { BoardSnapshot, Id } from '../../../../src/shared/types'
import type { ModelUsage } from '../model'
import type { Embedder, Vector } from './embedder'
import { byScore, linkedTo, type RelatedNode } from './keywords'
import { boardVectors, cosine, type EmbedOptions } from './vectors'

export type { RelatedNode }

export interface RelatedOptions extends EmbedOptions {
  /** Most nodes to return. Default 8. */
  limit?: number
  /**
   * Drop nodes below this cosine similarity. Default 0.3, a first guess for text-embedding-3 models, where
   * unrelated short texts tend to land below it. Tune it with real vectors.
   */
  minSimilarity?: number
}

export interface SimilarResult {
  /** Best first, `score` being cosine similarity. */
  related: RelatedNode[]
  /** What the provider was paid for; null when every vector came from the cache. */
  usage: ModelUsage | null
}

export const RELATED_DEFAULTS = { limit: 8, minSimilarity: 0.3 } as const

/**
 * Other nodes on the board closest in meaning to `nodeId` ("related nodes", PRD D7), without itself or
 * nodes an edge already joins to it. Throws if the node isn't on the board; the route answers 404 first.
 */
export async function relatedNodes(snapshot: BoardSnapshot, nodeId: Id, embedder: Embedder, options: RelatedOptions = {}): Promise<SimilarResult> {
  if (!snapshot.nodes.some((n) => n.id === nodeId)) throw new Error(`node ${nodeId} is not on the board`)
  const { nodes, usage } = await boardVectors(snapshot, embedder, options)
  const skip = linkedTo(snapshot, nodeId).add(nodeId)
  return { related: rank(nodes.get(nodeId)!, nodes, skip, options), usage }
}

/**
 * Board nodes closest in meaning to any text: a term picked in a brief, or a concept the AI is about to
 * propose, so concept matching (LX7) can offer the existing node instead of a duplicate.
 */
export async function similarNodes(
  snapshot: BoardSnapshot,
  text: string,
  embedder: Embedder,
  options: RelatedOptions & { exclude?: Iterable<Id> } = {},
): Promise<SimilarResult> {
  const { nodes, extra, usage } = await boardVectors(snapshot, embedder, { ...options, extraTexts: [text] })
  return { related: rank(extra[0], nodes, new Set(options.exclude ?? []), options), usage }
}

function rank(query: Vector, nodes: Map<Id, Vector>, skip: Set<Id>, options: RelatedOptions): RelatedNode[] {
  const limit = Math.max(0, Math.floor(options.limit ?? RELATED_DEFAULTS.limit))
  const floor = options.minSimilarity ?? RELATED_DEFAULTS.minSimilarity
  const scored: RelatedNode[] = []
  for (const [id, v] of nodes) {
    if (skip.has(id)) continue
    const score = cosine(query, v)
    if (score >= floor) scored.push({ nodeId: id, score: Math.round(score * 1000) / 1000 })
  }
  return scored.sort(byScore).slice(0, limit)
}
