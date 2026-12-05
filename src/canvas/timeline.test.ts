import { describe, expect, it } from 'vitest'
import type { NodeFields, NodeKind } from '../shared/types'
import type { ViewNode } from '../types'
import { barGeometry, DAY_MS, dayStart, daysBetween, dragDays, hasDates, shiftDatesPatch, timelineBars, timelineRange, toYmd } from './timeline'

const vnode = (id: string, kind: NodeKind, fields?: NodeFields): ViewNode => ({
  id, kind, clusterId: '', title: id, type: '', status: 'new', x: 0, y: 0, takeaway: '', content: '', comments: [], fields,
})

describe('date helpers', () => {
  it('dayStart aligns a date to UTC midnight', () => {
    expect(toYmd(dayStart('2026-12-05')!)).toBe('2026-12-05')
    expect(toYmd(dayStart('2026-12-05T18:30:00Z')!)).toBe('2026-12-05')
    expect(dayStart(undefined)).toBeNull()
  })
  it('daysBetween counts whole days', () => {
    expect(daysBetween(dayStart('2026-12-01')!, dayStart('2026-12-08')!)).toBe(7)
  })
})

describe('hasDates', () => {
  it('is true for a task/milestone with a start or due date', () => {
    expect(hasDates(vnode('a', 'task', { dueDate: '2026-12-05' }))).toBe(true)
    expect(hasDates(vnode('b', 'milestone', { startDate: '2026-12-05' }))).toBe(true)
  })
  it('is false for a concept, or a task with no dates', () => {
    expect(hasDates(vnode('c', 'concept', { dueDate: '2026-12-05' }))).toBe(false)
    expect(hasDates(vnode('d', 'task'))).toBe(false)
  })
})

describe('timelineBars', () => {
  it('spans start→due, or a single day for one date, sorted by start', () => {
    const bars = timelineBars([
      vnode('late', 'task', { startDate: '2026-12-10', dueDate: '2026-12-12' }),
      vnode('early', 'task', { dueDate: '2026-12-05' }),
    ])
    expect(bars.map((b) => b.node.id)).toEqual(['early', 'late'])
    expect(bars[0].start).toBe(bars[0].end) // single day
    expect(daysBetween(bars[1].start, bars[1].end)).toBe(2)
  })
})

describe('timelineRange + barGeometry', () => {
  it('pads the range and places bars by day', () => {
    const bars = timelineBars([vnode('t', 'task', { startDate: '2026-12-05', dueDate: '2026-12-07' })])
    const range = timelineRange(bars, 2)
    expect(range.min).toBe(dayStart('2026-12-03'))
    const g = barGeometry(bars[0], range, 10)
    expect(g.x).toBe(2 * 10) // two pad days in
    expect(g.width).toBe(3 * 10) // 3 inclusive days
  })
  it('falls back to a 14-day window when there are no bars', () => {
    const range = timelineRange([], 2, dayStart('2026-12-05')!)
    expect(range.days).toBe(14)
  })
})

describe('dragging', () => {
  it('dragDays rounds a pixel delta to whole days', () => {
    expect(dragDays(23, 10)).toBe(2)
    expect(dragDays(-14, 10)).toBe(-1)
  })
  it('shiftDatesPatch moves only the dates the node has', () => {
    expect(shiftDatesPatch(vnode('a', 'task', { dueDate: '2026-12-05' }), 3)).toEqual({ dueDate: '2026-12-08' })
    const both = shiftDatesPatch(vnode('b', 'task', { startDate: '2026-12-05', dueDate: '2026-12-07' }), -2)
    expect(both).toEqual({ startDate: '2026-12-03', dueDate: '2026-12-05' })
  })
})

describe('DAY_MS', () => {
  it('is one day', () => expect(DAY_MS).toBe(86400000))
})
