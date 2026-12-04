import { describe, expect, it } from 'vitest'
import { cardStatus, groupKanban, listRows, sortRows, type ListRow } from './boardViews'
import type { NodeKind, TaskPriority, TaskStatus } from '../shared/types'
import type { ViewCluster, ViewGraph, ViewNode } from '../types'

function vnode(
  id: string,
  kind: NodeKind,
  opts: { clusterId?: string; taskStatus?: TaskStatus; priority?: TaskPriority; dueDate?: string; title?: string } = {},
): ViewNode {
  return {
    id,
    kind,
    clusterId: opts.clusterId ?? '',
    title: opts.title ?? id,
    type: '',
    status: 'new',
    x: 0,
    y: 0,
    takeaway: '',
    content: '',
    comments: [],
    fields:
      opts.taskStatus || opts.priority || opts.dueDate
        ? { taskStatus: opts.taskStatus, priority: opts.priority, dueDate: opts.dueDate }
        : undefined,
  }
}

const cluster = (id: string, name: string): ViewCluster => ({ id, name, theme: 'indigo', x: 0, y: 0, w: 10, h: 10, unlocked: true })

function graph(nodes: ViewNode[], clusters: ViewCluster[] = []): ViewGraph {
  return { clusters, nodes, edges: [] }
}

describe('cardStatus', () => {
  it('uses taskStatus, falling back to todo', () => {
    expect(cardStatus(vnode('a', 'task', { taskStatus: 'done' }))).toBe('done')
    expect(cardStatus(vnode('a', 'task'))).toBe('todo')
  })
})

describe('groupKanban', () => {
  it('only task and milestone nodes become cards', () => {
    const g = graph([
      vnode('t', 'task', { taskStatus: 'todo' }),
      vnode('m', 'milestone', { taskStatus: 'todo' }),
      vnode('c', 'concept'),
      vnode('n', 'note'),
    ])
    const cols = groupKanban(g)
    const allCards = cols.flatMap((col) => col.groups.flatMap((gr) => gr.cards.map((n) => n.id)))
    expect(allCards.sort()).toEqual(['m', 't'])
  })

  it('places each card in its status column, absent status as todo', () => {
    const g = graph([
      vnode('a', 'task'),
      vnode('b', 'task', { taskStatus: 'in_progress' }),
      vnode('d', 'task', { taskStatus: 'done' }),
    ])
    const cols = groupKanban(g)
    const idsIn = (s: TaskStatus) => cols.find((c) => c.status === s)!.groups.flatMap((gr) => gr.cards.map((n) => n.id))
    expect(idsIn('todo')).toEqual(['a'])
    expect(idsIn('in_progress')).toEqual(['b'])
    expect(idsIn('done')).toEqual(['d'])
    expect(idsIn('blocked')).toEqual([])
  })

  it('groups by cluster with loose nodes in a trailing "No box" group', () => {
    const g = graph(
      [
        vnode('a', 'task', { taskStatus: 'todo', clusterId: 'c1' }),
        vnode('b', 'task', { taskStatus: 'todo' }),
      ],
      [cluster('c1', 'Box One')],
    )
    const todo = groupKanban(g).find((c) => c.status === 'todo')!
    expect(todo.groups.map((gr) => [gr.clusterName, gr.cards.map((n) => n.id)])).toEqual([
      ['Box One', ['a']],
      ['No box', ['b']],
    ])
  })

  it('column count equals the number of cards in it', () => {
    const g = graph([vnode('a', 'task'), vnode('b', 'task'), vnode('d', 'task', { taskStatus: 'done' })])
    const cols = groupKanban(g)
    for (const c of cols) {
      expect(c.count).toBe(c.groups.reduce((s, gr) => s + gr.cards.length, 0))
    }
    expect(cols.find((c) => c.status === 'todo')!.count).toBe(2)
  })

  it('does not mutate the graph', () => {
    const g = graph([vnode('a', 'task')])
    const snap = JSON.stringify(g)
    groupKanban(g)
    expect(JSON.stringify(g)).toBe(snap)
  })
})

describe('listRows', () => {
  it('returns one row per node and mirrors blockedIds', () => {
    const g = graph([vnode('a', 'task', { taskStatus: 'todo' }), vnode('c', 'concept')])
    const rows = listRows(g, new Set(['a']))
    expect(rows.map((r) => r.node.id)).toEqual(['a', 'c'])
    expect(rows.find((r) => r.node.id === 'a')!.blocked).toBe(true)
    expect(rows.find((r) => r.node.id === 'c')!.blocked).toBe(false)
  })

  it('shows task status for task nodes and mastery status otherwise', () => {
    const g = graph([vnode('a', 'task', { taskStatus: 'in_progress' }), vnode('c', 'concept')])
    const rows = listRows(g, new Set())
    expect(rows.find((r) => r.node.id === 'a')!.statusLabel).toBe('In progress')
    expect(rows.find((r) => r.node.id === 'c')!.statusLabel).toBe('Not started')
  })

  it('leaves absent priority and dueDate undefined', () => {
    const rows = listRows(graph([vnode('a', 'task')]), new Set())
    expect(rows[0].priority).toBeUndefined()
    expect(rows[0].dueDate).toBeUndefined()
  })
})

describe('sortRows', () => {
  const rows = (): ListRow[] =>
    listRows(
      graph([
        vnode('b', 'task', { title: 'Beta' }),
        vnode('a', 'task', { title: 'Alpha' }),
        vnode('c', 'task', { title: 'Alpha' }),
      ]),
      new Set(),
    )

  it('sorts ascending then descending by title', () => {
    const asc = sortRows(rows(), 'title', 'asc').map((r) => r.node.id)
    expect(asc).toEqual(['a', 'c', 'b'])
    const desc = sortRows(rows(), 'title', 'desc').map((r) => r.node.id)
    expect(desc).toEqual(['b', 'a', 'c'])
  })

  it('is stable for equal values (a before c, both "Alpha")', () => {
    const asc = sortRows(rows(), 'title', 'asc').map((r) => r.node.id)
    expect(asc.indexOf('a')).toBeLessThan(asc.indexOf('c'))
  })

  it('returns a new array and does not mutate the input', () => {
    const input = rows()
    const before = input.map((r) => r.node.id)
    const out = sortRows(input, 'title', 'asc')
    expect(out).not.toBe(input)
    expect(input.map((r) => r.node.id)).toEqual(before)
  })
})
