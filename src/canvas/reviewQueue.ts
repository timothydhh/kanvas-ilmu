/**
 * Review queue for spaced repetition (A3.7). Pure, unit-tested without a DOM.
 *
 * Mastery is private per user (progress store). A node is "due" when its status
 * is `review` (explicitly flagged for review) or `learning` (seen, not yet
 * mastered). `review` comes first — those were scheduled back deliberately.
 * `new` and `mastered` are not in the queue.
 */
import type { MasteryStatus } from '../shared/types'
import type { ViewNode } from '../types'

export interface ReviewEntry {
  node: ViewNode
  status: MasteryStatus
}

const DUE_ORDER: MasteryStatus[] = ['review', 'learning']

/** Is this status due for review? */
export function isDue(status: MasteryStatus): boolean {
  return status === 'review' || status === 'learning'
}

/**
 * The review queue: due nodes, `review` before `learning`, each group kept in
 * board order. Notes are skipped (they carry no mastery). `statusOf` reads the
 * effective (personal) status of a node.
 */
export function reviewQueue(nodes: readonly ViewNode[], statusOf: (n: ViewNode) => MasteryStatus): ReviewEntry[] {
  const due = nodes
    .filter((n) => n.kind !== 'note')
    .map((n) => ({ node: n, status: statusOf(n) }))
    .filter((e) => isDue(e.status))
  return due.sort((a, b) => DUE_ORDER.indexOf(a.status) - DUE_ORDER.indexOf(b.status))
}

/** A short summary for the queue header: how many are due, split by status. */
export function reviewCounts(entries: readonly ReviewEntry[]): { total: number; review: number; learning: number } {
  let review = 0
  let learning = 0
  for (const e of entries) {
    if (e.status === 'review') review++
    else if (e.status === 'learning') learning++
  }
  return { total: entries.length, review, learning }
}
