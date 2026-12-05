import { describe, expect, it } from 'vitest'
import type { MasteryStatus, NodeKind } from '../shared/types'
import type { ViewNode } from '../types'
import { isDue, reviewCounts, reviewQueue } from './reviewQueue'

const vnode = (id: string, kind: NodeKind = 'concept'): ViewNode => ({
  id, kind, clusterId: '', title: id, type: '', status: 'new', x: 0, y: 0, takeaway: '', content: '', comments: [],
})
const status: Record<string, MasteryStatus> = {}
const statusOf = (n: ViewNode) => status[n.id] ?? 'new'

describe('isDue', () => {
  it('is true for review and learning only', () => {
    expect(isDue('review')).toBe(true)
    expect(isDue('learning')).toBe(true)
    expect(isDue('new')).toBe(false)
    expect(isDue('mastered')).toBe(false)
  })
})

describe('reviewQueue', () => {
  it('lists due nodes with review before learning', () => {
    Object.assign(status, { a: 'learning', b: 'review', c: 'new', d: 'mastered', e: 'review' })
    const q = reviewQueue([vnode('a'), vnode('b'), vnode('c'), vnode('d'), vnode('e')], statusOf)
    expect(q.map((e) => e.node.id)).toEqual(['b', 'e', 'a'])
  })
  it('skips notes (no mastery)', () => {
    const s: Record<string, MasteryStatus> = { n1: 'review' }
    expect(reviewQueue([vnode('n1', 'note')], (n) => s[n.id] ?? 'new')).toEqual([])
  })
  it('is empty when nothing is due', () => {
    expect(reviewQueue([vnode('x'), vnode('y')], () => 'mastered')).toEqual([])
  })
})

describe('reviewCounts', () => {
  it('splits the total by status', () => {
    const entries = [
      { node: vnode('a'), status: 'review' as const },
      { node: vnode('b'), status: 'learning' as const },
      { node: vnode('c'), status: 'review' as const },
    ]
    expect(reviewCounts(entries)).toEqual({ total: 3, review: 2, learning: 1 })
  })
})
