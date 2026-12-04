import type { Op } from '../../../../src/shared/ops'
import type { BoardSnapshot, Cluster, GraphNode, Id, SourceRef } from '../../../../src/shared/types'
import { titleKey } from '../context'
import type { ExtractedPage } from '../extract/index'
import { MAX_SOURCES_PER_NODE } from '../ground'
import { normalizeText } from './search'

/**
 * Upload mid-chat (Study Friend FR10, Flow C): after a file's map is proposed next to the starter map, the
 * user picks how the two merge. Keeping both needs no change; the other two choices are proposals built here,
 * with no model call: citing the file on matching nodes, or removing the starter map.
 */

export const MERGE_CHOICES = ['keep', 'sources', 'replace'] as const
export type MergeChoice = (typeof MERGE_CHOICES)[number]

const cites = (n: GraphNode, fileId: Id) => n.sources?.some((s) => s.fileId === fileId) ?? false

/** Whether the file's map is on the board yet: some node cites the file. */
export function fileMapOnBoard(snapshot: BoardSnapshot, fileId: Id): boolean {
  return snapshot.nodes.some((n) => cites(n, fileId))
}

/**
 * The boxes of the starter map: boxes whose nodes are all concepts with no source, the way Friend builds a map
 * from a goal alone (Friend §5.5 rule 6). A box the user added a task, note or source to is not one of them.
 */
export function starterBoxes(snapshot: BoardSnapshot): { box: Cluster; nodes: GraphNode[] }[] {
  return snapshot.clusters.flatMap((box) => {
    const nodes = snapshot.nodes.filter((n) => n.clusterId === box.id)
    return nodes.length && nodes.every((n) => n.kind === 'concept' && !n.sources?.length) ? [{ box, nodes }] : []
  })
}

/** Lower case, no accents, words split on anything that isn't a letter or digit, padded so a phrase matches whole words. */
const words = (text: string) => ` ${normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
// Shorter titles ("AI", "Go") would match inside too much ordinary text.
const MIN_TITLE_CHARS = 3

/**
 * "Attach as sources": every concept node that doesn't cite the file yet, whose title appears in the file's text
 * or matches a node of the file's map already on the board, gets the file as a source, with the pages it is on.
 * Existing sources stay. One `update_node` per node, in board order.
 */
export function attachSourcesOps(snapshot: BoardSnapshot, fileId: Id, pages: readonly ExtractedPage[]): Op[] {
  const texts = pages.map((p) => ({ page: p.page, text: words(p.text) }))
  // A node of the file's map already on the board lends its pages to a node with the same title.
  const fromMap = new Map<string, SourceRef[]>()
  for (const n of snapshot.nodes) {
    if (!cites(n, fileId)) continue
    fromMap.set(titleKey(n.title), [...(fromMap.get(titleKey(n.title)) ?? []), ...(n.sources ?? []).filter((s) => s.fileId === fileId)])
  }

  const ops: Op[] = []
  for (const n of snapshot.nodes) {
    if (n.kind !== 'concept' || cites(n, fileId)) continue
    const phrase = words(n.title)
    const inText = phrase.trim().length >= MIN_TITLE_CHARS ? texts.filter((t) => t.text.includes(phrase)) : []
    const found: SourceRef[] = [...(fromMap.get(titleKey(n.title)) ?? []), ...inText.map((t) => (t.page === null ? { fileId } : { fileId, page: t.page }))]
    if (!found.length) continue
    // Whole-file and per-page refs to the same file: the pages say more, so a bare file ref only stays alone.
    const paged = found.filter((s) => s.page !== undefined)
    const unique = [...new Map((paged.length ? paged : found.slice(0, 1)).map((s) => [s.page ?? 0, { fileId, ...(s.page !== undefined ? { page: s.page } : {}) }])).values()]
    ops.push({ op: 'update_node', id: n.id, patch: { sources: [...(n.sources ?? []), ...unique.slice(0, MAX_SOURCES_PER_NODE)] } })
  }
  return ops
}

/**
 * "Replace the starter map": deletes the starter boxes with their nodes, leaving everything else. The ops are
 * all deletes, so the job sends them in their own event with this warning (C-3), and the user confirms them.
 */
export function replaceOps(snapshot: BoardSnapshot): { ops: Op[]; warning: string } | null {
  const starter = starterBoxes(snapshot)
  if (!starter.length) return null
  const nodes = starter.reduce((sum, s) => sum + s.nodes.length, 0)
  const names = starter.map((s) => `"${s.box.name}"`).join(', ')
  return {
    ops: starter.map((s): Op => ({ op: 'delete_cluster', id: s.box.id, keepNodes: false })),
    warning: `This proposal deletes ${starter.length === 1 ? 'the box' : `${starter.length} boxes`} ${names} and the ${nodes} ${nodes === 1 ? 'node' : 'nodes'} in ${starter.length === 1 ? 'it' : 'them'}. Check them before you accept.`,
  }
}
