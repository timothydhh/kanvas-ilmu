import { describe, expect, it } from 'vitest'
import type { NodeKind, TaskStatus } from '../shared/types'
import type { ViewEdge, ViewGraph, ViewNode } from '../types'
import { CANVAS_FILTERS, matchingNodeIds, nodeMatchesFilter } from './filters'
import { blockedTaskIds } from './blocked'

function vnode(id: string, kind: NodeKind, fields?: ViewNode['fields'], status: ViewNode['status'] = 'new'): ViewNode {
  return { id, kind, clusterId: '', title: id, type: '', status, x: 0, y: 0, takeaway: '', content: '', comments: [], fields }
}
const blocksEdge = (from: string, to: string): ViewEdge => ({ id: `${from}->${to}`, from, to, label: 'blocks' })
const graph = (nodes: ViewNode[], edges: ViewEdge[] = []): ViewGraph => ({ clusters: [], nodes, edges })
const none = new Set<string>()

describe('CANVAS_FILTERS', () => {
  it('offers the four PM7 presets', () => {
    expect(CANVAS_FILTERS.map((f) => f.id)).toEqual(['my-tasks', 'due-this-week', 'blocked', 'not-started'])
  })
})

describe('my-tasks', () => {
  it('matches tasks assigned to me', () => {
    const mine = vnode('a', 'task', { assignees: ['me'] })
    const theirs = vnode('b', 'task', { assignees: ['you'] })
    expect(nodeMatchesFilter(mine, 'my-tasks', none, { meUserId: 'me' })).toBe(true)
    expect(nodeMatchesFilter(theirs, 'my-tasks', none, { meUserId: 'me' })).toBe(false)
  })
  it('excludes non-task nodes', () => {
    expect(nodeMatchesFilter(vnode('c', 'concept'), 'my-tasks', none, { meUserId: 'me' })).toBe(false)
  })
  it('with no user id, shows every task (single-user/demo)', () => {
    expect(nodeMatchesFilter(vnode('a', 'task'), 'my-tasks', none)).toBe(true)
  })
})

describe('blocked', () => {
  it('matches only ids in the blocked set', () => {
    const g = graph([vnode('a', 'task', { taskStatus: 'in_progress' as TaskStatus }), vnode('b', 'task', { taskStatus: 'todo' })], [blocksEdge('a', 'b')])
    const blocked = blockedTaskIds(g)
    expect(nodeMatchesFilter(g.nodes[1], 'blocked', blocked)).toBe(true)
    expect(nodeMatchesFilter(g.nodes[0], 'blocked', blocked)).toBe(false)
  })
})

describe('not-started', () => {
  it('matches todo tasks and new concepts', () => {
    expect(nodeMatchesFilter(vnode('a', 'task', { taskStatus: 'todo' }), 'not-started', none)).toBe(true)
    expect(nodeMatchesFilter(vnode('b', 'task', { taskStatus: 'done' }), 'not-started', none)).toBe(false)
    expect(nodeMatchesFilter(vnode('c', 'concept', undefined, 'new'), 'not-started', none)).toBe(true)
    expect(nodeMatchesFilter(vnode('d', 'concept', undefined, 'mastered'), 'not-started', none)).toBe(false)
  })
})

describe('due-this-week', () => {
  const now = new Date('2026-12-05T12:00:00Z')
  it('matches a due date within the next 7 days', () => {
    expect(nodeMatchesFilter(vnode('a', 'task', { dueDate: '2026-12-08' }), 'due-this-week', none, { now })).toBe(true)
  })
  it('excludes a due date further out or in the past', () => {
    expect(nodeMatchesFilter(vnode('a', 'task', { dueDate: '2026-12-20' }), 'due-this-week', none, { now })).toBe(false)
    expect(nodeMatchesFilter(vnode('b', 'task', { dueDate: '2026-12-01' }), 'due-this-week', none, { now })).toBe(false)
  })
  it('excludes a node with no due date', () => {
    expect(nodeMatchesFilter(vnode('c', 'task'), 'due-this-week', none, { now })).toBe(false)
  })
})

describe('matchingNodeIds', () => {
  it('returns every id when the filter is null (nothing faded)', () => {
    const g = graph([vnode('a', 'concept'), vnode('b', 'task')])
    expect(matchingNodeIds(g, null)).toEqual(new Set(['a', 'b']))
  })
  it('returns only the matches for an active filter', () => {
    const g = graph([vnode('a', 'task', { taskStatus: 'todo' }), vnode('b', 'task', { taskStatus: 'done' })])
    expect(matchingNodeIds(g, 'not-started')).toEqual(new Set(['a']))
  })
})
