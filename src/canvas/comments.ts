/**
 * Comment helpers for the node discussion panel (U26). Pure, so unit-tested
 * without a DOM. The real persistence is Track B's K7 API (handoff #141); this
 * is the Track-A UI logic, which works on the existing NodeComment model.
 */
import type { NodeComment } from '../types'

export interface CommentThread {
  root: NodeComment
  replies: NodeComment[]
}

/**
 * Group flat comments into threads: a top-level comment and its replies (by
 * parentId). Order within a thread follows the input order. Comments whose
 * parent is missing are treated as top-level so none are lost.
 */
export function threadComments(comments: readonly NodeComment[]): CommentThread[] {
  const byId = new Map<string, NodeComment>()
  for (const c of comments) if (c.id) byId.set(c.id, c)
  const threads: CommentThread[] = []
  const indexOfRoot = new Map<string, number>()
  for (const c of comments) {
    const hasParent = c.parentId && byId.has(c.parentId)
    if (!hasParent) {
      indexOfRoot.set(c.id ?? `${threads.length}`, threads.length)
      threads.push({ root: c, replies: [] })
    } else {
      const idx = indexOfRoot.get(c.parentId as string)
      if (idx === undefined) {
        // Parent not yet seen as a root (out-of-order): fall back to top-level.
        indexOfRoot.set(c.id ?? `${threads.length}`, threads.length)
        threads.push({ root: c, replies: [] })
      } else {
        threads[idx].replies.push(c)
      }
    }
  }
  return threads
}

/** Only unresolved threads (a thread is resolved when its root is). */
export function openThreads(threads: readonly CommentThread[]): CommentThread[] {
  return threads.filter((t) => !t.root.resolved)
}

const MENTION_RE = /@([\w][\w.-]*)/g

/** The @mentioned handles in a comment body, lower-cased, de-duplicated, in order. */
export function mentionsIn(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const m of text.matchAll(MENTION_RE)) {
    const handle = m[1].toLowerCase()
    if (!seen.has(handle)) {
      seen.add(handle)
      out.push(handle)
    }
  }
  return out
}

/** Split a comment body into text and mention tokens, for rendering @name as a chip. */
export function tokenizeMentions(text: string): Array<{ kind: 'text' | 'mention'; value: string }> {
  const parts: Array<{ kind: 'text' | 'mention'; value: string }> = []
  let last = 0
  for (const m of text.matchAll(MENTION_RE)) {
    const start = m.index ?? 0
    if (start > last) parts.push({ kind: 'text', value: text.slice(last, start) })
    parts.push({ kind: 'mention', value: m[1] })
    last = start + m[0].length
  }
  if (last < text.length) parts.push({ kind: 'text', value: text.slice(last) })
  return parts
}
