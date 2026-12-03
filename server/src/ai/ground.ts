import type { Id, SourceRef } from '../../../src/shared/types'
import type { MapDraft } from './draft'

/** Most page sources one node keeps. The brief shows a few, not every page an overview touches. */
export const MAX_SOURCES_PER_NODE = 5

/** Where the nodes of a map made from a file came from (PRD §8.3 step 7). */
export interface Grounding {
  fileId: Id
  /** Valid pages per draft key, in the order the model gave them. */
  pages: ReadonlyMap<string, readonly number[]>
}

/**
 * Keeps only pages the model was shown, so a made-up or out-of-range page never reaches the batch.
 * `shown` is every page or slide whose text was in the material; empty for files without pages.
 */
export function groundDraft(draft: MapDraft, fileId: Id, shown: Iterable<number>): Grounding {
  const valid = new Set(shown)
  const pages = new Map<string, number[]>()
  for (const n of draft.nodes) {
    if (pages.has(n.key)) continue
    const kept = [...new Set(n.pages ?? [])].filter((p) => valid.has(p)).slice(0, MAX_SOURCES_PER_NODE)
    pages.set(n.key, kept)
  }
  return { fileId, pages }
}

/** Every node from a file gets a source: its valid pages, or the whole file when it has none (C1.6). */
export function sourcesOf(g: Grounding, key: string): SourceRef[] {
  const pages = g.pages.get(key)
  return pages?.length ? pages.map((page) => ({ fileId: g.fileId, page })) : [{ fileId: g.fileId }]
}
