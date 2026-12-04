import type { Id, SourceRef } from '../../../src/shared/types'

/** Most page sources one node keeps. The brief shows a few, not every page an overview touches. */
export const MAX_SOURCES_PER_NODE = 5

/** Where the nodes of a map made from a file came from (PRD §8.3 step 7). */
export interface Grounding {
  fileId: Id
  /** Every page or slide whose text was in the material; empty for files without pages. */
  shown: ReadonlySet<number>
}

/**
 * Every node from a file gets a source (C1.6): the pages it names that the model was shown, in its order,
 * or the whole file when none are left. A made-up or out-of-range page never reaches the batch.
 * Each says it is an uploaded file (LX26), so the brief can show course material apart from AI additions.
 */
export function sourcesOf(g: Grounding, pages: readonly number[] | undefined): SourceRef[] {
  const kept = [...new Set(pages ?? [])].filter((p) => g.shown.has(p)).slice(0, MAX_SOURCES_PER_NODE)
  return kept.length ? kept.map((page) => ({ fileId: g.fileId, page, kind: 'file' })) : [{ fileId: g.fileId, kind: 'file' }]
}
