import { describe, expect, it } from 'vitest'
import { blockedTaskIds, blockersOf, isSatisfiedBlocker } from './blocked'
import { checkBatch, OP_SCHEMA_VERSION, type Op, type OpBatch } from '../shared/ops'
import type { BoardSnapshot, NodeKind, TaskStatus } from '../shared/types'
import type { ViewEdge, ViewGraph, ViewNode } from '../types'

// --- ViewGraph fixtures -----------------------------------------------------

function vnode(id: string, kind: NodeKind, taskStatus?: TaskStatus): ViewNode {
  return {
    id,
    kind,
    clusterId: '',
    title: id,
    type: '',
    status: 'new',
    x: 0,
    y: 0,
    takeaway: '',
    content: '',
    comments: [],
    fields: taskStatus ? { taskStatus } : undefined,
  }
}

const blocksEdge = (from: string, to: string, id = `${from}->${to}`): ViewEdge => ({ id, from, to, label: 'blocks' })

function graph(nodes: ViewNode[], edges: ViewEdge[]): ViewGraph {
  return { clusters: [], nodes, edges }
}

describe('blockedTaskIds', () => {
  it('blocks a task whose blocker is not done (Req 1.1)', () => {
    const g = graph([vnode('a', 'task', 'in_progress'), vnode('b', 'task', 'todo')], [blocksEdge('a', 'b')])
    expect([...blockedTaskIds(g)]).toEqual(['b'])
  })

  it('clears when the blocker is done (Req 1.2)', () => {
    const g = graph([vnode('a', 'task', 'done'), vnode('b', 'task', 'todo')], [blocksEdge('a', 'b')])
    expect(blockedTaskIds(g).size).toBe(0)
  })

  it('is not blocked with no blocker (Req 1.3)', () => {
    const g = graph([vnode('b', 'task', 'todo')], [])
    expect(blockedTaskIds(g).size).toBe(0)
  })

  it('only task and milestone kinds can be blocked (Req 1.4)', () => {
    const g = graph(
      [vnode('a', 'task', 'todo'), vnode('c', 'concept'), vnode('m', 'milestone', 'todo')],
      [blocksEdge('a', 'c'), blocksEdge('a', 'm')],
    )
    const set = blockedTaskIds(g)
    expect(set.has('c')).toBe(false)
    expect(set.has('m')).toBe(true)
  })

  it('a blocker with no task status still blocks (Req 1.5)', () => {
    const g = graph([vnode('a', 'task'), vnode('b', 'task', 'todo')], [blocksEdge('a', 'b')])
    expect(blockedTaskIds(g).has('b')).toBe(true)
  })

  it('stays blocked until every blocker is done', () => {
    const base = [vnode('x', 'task', 'done'), vnode('y', 'task', 'in_progress'), vnode('t', 'task', 'todo')]
    const edges = [blocksEdge('x', 't'), blocksEdge('y', 't')]
    expect(blockedTaskIds(graph(base, edges)).has('t')).toBe(true)
    const allDone = [vnode('x', 'task', 'done'), vnode('y', 'task', 'done'), vnode('t', 'task', 'todo')]
    expect(blockedTaskIds(graph(allDone, edges)).has('t')).toBe(false)
  })

  it('ignores edges with a missing endpoint without throwing (Req 4.3)', () => {
    const g = graph([vnode('b', 'task', 'todo')], [blocksEdge('ghost', 'b'), blocksEdge('b', 'gone')])
    expect(() => blockedTaskIds(g)).not.toThrow()
    expect(blockedTaskIds(g).size).toBe(0)
  })

  it('does not treat non-blocks edges as dependencies', () => {
    const g: ViewGraph = graph(
      [vnode('a', 'task', 'todo'), vnode('b', 'task', 'todo')],
      [{ id: 'e', from: 'a', to: 'b', label: 'prerequisite of' }],
    )
    expect(blockedTaskIds(g).size).toBe(0)
  })

  it('is independent of node and edge order', () => {
    const nodes = [vnode('a', 'task', 'todo'), vnode('b', 'task', 'todo')]
    const edges = [blocksEdge('a', 'b')]
    const forward = [...blockedTaskIds(graph(nodes, edges))]
    const reversed = [...blockedTaskIds(graph([...nodes].reverse(), [...edges].reverse()))]
    expect(reversed).toEqual(forward)
  })

  it('does not mutate the graph (Req 1.6)', () => {
    const g = graph([vnode('a', 'task', 'todo'), vnode('b', 'task', 'todo')], [blocksEdge('a', 'b')])
    const snapshot = JSON.stringify(g)
    blockedTaskIds(g)
    expect(JSON.stringify(g)).toBe(snapshot)
  })
})

describe('isSatisfiedBlocker', () => {
  it('is satisfied only when done', () => {
    expect(isSatisfiedBlocker(vnode('a', 'task', 'done'))).toBe(true)
    expect(isSatisfiedBlocker(vnode('a', 'task', 'in_progress'))).toBe(false)
    expect(isSatisfiedBlocker(vnode('a', 'task'))).toBe(false)
  })
})

describe('blockersOf', () => {
  it('lists each blocker with the right satisfied flag (Req 3.2)', () => {
    const g = graph(
      [vnode('x', 'task', 'done'), vnode('y', 'task', 'todo'), vnode('t', 'task', 'todo')],
      [blocksEdge('x', 't'), blocksEdge('y', 't')],
    )
    const blockers = blockersOf(g, 't')
    expect(blockers.map((b) => [b.node.id, b.satisfied])).toEqual([
      ['x', true],
      ['y', false],
    ])
  })

  it('agrees with blockedTaskIds: unsatisfied blocker exists iff blocked', () => {
    const g = graph([vnode('x', 'task', 'todo'), vnode('t', 'task', 'todo')], [blocksEdge('x', 't')])
    const blocked = blockedTaskIds(g).has('t')
    const hasUnsatisfied = blockersOf(g, 't').some((b) => !b.satisfied)
    expect(hasUnsatisfied).toBe(blocked)
  })

  it('returns [] for a node with no blockers (Req 3.5)', () => {
    const g = graph([vnode('t', 'task', 'todo')], [])
    expect(blockersOf(g, 't')).toEqual([])
  })
})

// --- cycle rejection (Req 4.2): the shared contract already guards this ------

describe('blocks edges cannot form a cycle (checkBatch)', () => {
  const twoTasks: BoardSnapshot = {
    clusters: [],
    nodes: [
      { id: 'a', clusterId: null, kind: 'task', title: 'A', x: 0, y: 0 },
      { id: 'b', clusterId: null, kind: 'task', title: 'B', x: 100, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'a', to: 'b', label: 'blocks' }],
  }
  const batch = (ops: Op[]): OpBatch => ({
    batchId: 'b1',
    schemaVersion: OP_SCHEMA_VERSION,
    boardId: 'board1',
    author: { type: 'user', id: 'u1' },
    ops,
    state: 'applied',
    baseVersion: 0,
    createdAt: '2026-12-02T10:00:00Z',
  })

  it('rejects a blocks edge that closes a loop', () => {
    const r = checkBatch(twoTasks, batch([{ op: 'add_edge', id: 'e2', from: 'b', to: 'a', label: 'blocks' }]))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.map((e) => e.code)).toContain('cycle')
  })
})
