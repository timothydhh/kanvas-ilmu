import { describe, expect, it } from 'vitest'
import {
  applyOps, checkBatch, findCycleThrough, findOrderingCycle, invertOps, LIMITS, OpError, OP_SCHEMA_VERSION, validateBatch,
  type Op, type OpBatch,
} from './ops'
import type { BoardSnapshot } from './types'
import { node, sampleBoard } from './fixtures/sampleBoard'

const batch = (ops: Op[], extra: Partial<OpBatch> = {}): OpBatch => ({
  batchId: 'b1', schemaVersion: OP_SCHEMA_VERSION, boardId: 'board1', author: { type: 'user', id: 'u1' },
  ops, state: 'applied', baseVersion: 0, createdAt: '2026-12-02T10:00:00Z', ...extra,
})
const addNode = (id: string, clusterId: string | null = 'c1', extra: Partial<Extract<Op, { op: 'add_node' }>> = {}): Op =>
  ({ op: 'add_node', id, clusterId, kind: 'concept', title: `Node ${id}`, x: 10, y: 10, ...extra })
const edge = (id: string, from: string, to: string, label: Extract<Op, { op: 'add_edge' }>['label'] = 'used in'): Op =>
  ({ op: 'add_edge', id, from, to, label })

const norm = (g: BoardSnapshot) => ({
  clusters: [...g.clusters].sort((a, b) => a.id.localeCompare(b.id)),
  nodes: [...g.nodes].sort((a, b) => a.id.localeCompare(b.id)),
  edges: [...g.edges].sort((a, b) => a.id.localeCompare(b.id)),
})
const roundTrip = (g: BoardSnapshot, ops: Op[]) => {
  const after = applyOps(g, ops)
  expect(norm(applyOps(after, invertOps(g, ops)))).toStrictEqual(norm(g))
  // The undo batch must also be valid and survive JSON (server/sync path).
  const wire = JSON.parse(JSON.stringify(batch(invertOps(g, ops))))
  const r = checkBatch(after, wire)
  expect(r.errors).toEqual([])
  if (r.ok) expect(norm(r.result)).toStrictEqual(norm(g))
}

describe('applyOps', () => {
  it('does not mutate the input board', () => {
    const snap = JSON.stringify(sampleBoard)
    applyOps(sampleBoard, [addNode('d'), { op: 'move_nodes', moves: [{ id: 'a', x: 1, y: 2 }] }, { op: 'delete_node', id: 'b' }])
    expect(JSON.stringify(sampleBoard)).toBe(snap)
  })
  it('add_node merges data and fields', () => {
    const g = applyOps(sampleBoard, [addNode('d', null, { data: { takeaway: 'T' }, fields: { taskStatus: 'todo' } })])
    expect(g.nodes.find((n) => n.id === 'd')).toStrictEqual({ id: 'd', clusterId: null, kind: 'concept', title: 'Node d', x: 10, y: 10, takeaway: 'T', fields: { taskStatus: 'todo' } })
  })
  it('deleting a node removes its edges', () => {
    const g = applyOps(sampleBoard, [{ op: 'delete_node', id: 'b' }])
    expect(g.nodes.map((n) => n.id)).toEqual(['a', 'c'])
    expect(g.edges).toEqual([])
  })
  it('delete_cluster keepNodes makes members loose', () => {
    const g = applyOps(sampleBoard, [{ op: 'delete_cluster', id: 'c2', keepNodes: true }])
    expect(g.nodes.find((n) => n.id === 'c')?.clusterId).toBeNull()
    expect(g.edges).toHaveLength(2)
  })
  it('delete_cluster without keepNodes removes members and their edges', () => {
    const g = applyOps(sampleBoard, [{ op: 'delete_cluster', id: 'c1', keepNodes: false }])
    expect(g.nodes.map((n) => n.id)).toEqual(['c'])
    expect(g.edges).toEqual([])
  })
  it('throws OpError with code and op index', () => {
    try {
      applyOps(sampleBoard, [addNode('d'), { op: 'delete_edge', id: 'nope' }])
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(OpError)
      expect(e).toMatchObject({ opIndex: 1, code: 'missing_edge' })
    }
  })
  it('rejects duplicates and unknown ops', () => {
    expect(() => applyOps(sampleBoard, [addNode('a')])).toThrow(OpError)
    expect(() => applyOps(sampleBoard, [edge('e1', 'a', 'c')])).toThrow(OpError)
    expect(() => applyOps(sampleBoard, [{ op: 'nuke' } as never])).toThrow(OpError)
  })
})

describe('invertOps', () => {
  const cases: [string, Op[]][] = [
    ['add_cluster', [{ op: 'add_cluster', id: 'c3', name: 'New', theme: 'teal', x: 0, y: 900, w: 400, h: 300 }]],
    ['update_cluster', [{ op: 'update_cluster', id: 'c1', patch: { name: 'Renamed', w: 900, x: 5 } }]],
    ['delete_cluster keepNodes', [{ op: 'delete_cluster', id: 'c2', keepNodes: true }]],
    ['delete_cluster with nodes', [{ op: 'delete_cluster', id: 'c1', keepNodes: false }]],
    ['add_node', [addNode('d', 'c1', { data: { content: 'x' } })]],
    ['update_node', [{ op: 'update_node', id: 'a', patch: { title: 'New', kind: 'task' } }]],
    ['update_node adding optional fields', [{ op: 'update_node', id: 'b', patch: { takeaway: 'T', fields: { priority: 'high' } } }]],
    ['update_node removing optional fields', [{ op: 'update_node', id: 'a', patch: { takeaway: null, fields: null } }]],
    ['update_node making a node loose', [{ op: 'update_node', id: 'a', patch: { clusterId: null } }]],
    ['update_node grounding an AI node', [{ op: 'update_node', id: 'c', patch: { origin: { by: 'friend', messageId: 'm1', grounded: true }, sources: [{ fileId: 'f2', kind: 'file' }] } }]],
    ['move_nodes', [{ op: 'move_nodes', moves: [{ id: 'a', x: 5, y: 6 }, { id: 'c', x: 7, y: 8 }] }]],
    ['delete_node with edges and data', [{ op: 'delete_node', id: 'a' }]],
    ['add_edge custom', [{ op: 'add_edge', id: 'e3', from: 'a', to: 'c', label: 'custom', customLabel: 'inspired' }]],
    ['delete_edge', [{ op: 'delete_edge', id: 'e1' }]],
  ]
  it.each(cases)('round-trips %s', (_n, ops) => roundTrip(sampleBoard, ops))

  it('round-trips a multi-op batch where later ops depend on earlier ones', () => {
    roundTrip(sampleBoard, [
      { op: 'add_cluster', id: 'c3', name: 'AI', theme: 'amber', x: 0, y: 900, w: 600, h: 400 },
      addNode('d', 'c3'), addNode('e', 'c3'),
      edge('e3', 'd', 'e'), edge('e4', 'a', 'd', 'prerequisite of'),
      { op: 'update_node', id: 'd', patch: { title: 'Renamed' } },
      { op: 'move_nodes', moves: [{ id: 'd', x: 10, y: 950 }] },
      { op: 'delete_node', id: 'b' },
      { op: 'delete_cluster', id: 'c2', keepNodes: false },
    ])
  })
  it('round-trips update then delete of the same node', () => {
    roundTrip(sampleBoard, [{ op: 'update_node', id: 'a', patch: { title: 'Changed' } }, { op: 'delete_node', id: 'a' }])
  })
})

describe('validateBatch', () => {
  it('returns [] and checkBatch returns the result when valid', () => {
    expect(validateBatch(sampleBoard, batch([addNode('d')]))).toEqual([])
    const r = checkBatch(sampleBoard, batch([addNode('d')]))
    expect(r.ok && r.result.nodes).toHaveLength(4)
  })
  it('checks the batch header', () => {
    const errs = validateBatch(sampleBoard, batch([], { schemaVersion: 99, boardId: '', baseVersion: -1, createdAt: 'nope', state: 'x' as never }))
    expect(errs.map((e) => e.code)).toContain('unknown_schema_version')
    expect(errs.map((e) => e.message).join('|')).toMatch(/no ops/)
    expect(errs.map((e) => e.message).join('|')).toMatch(/boardId.*\|.*state|state/)
    expect(errs.length).toBeGreaterThanOrEqual(6)
  })
  it('uses specific error codes', () => {
    expect(validateBatch(sampleBoard, batch([edge('x', 'a', 'ghost')]))[0]).toMatchObject({ code: 'missing_node', opIndex: 0 })
    expect(validateBatch(sampleBoard, batch([addNode('a')]))[0]).toMatchObject({ code: 'duplicate_id' })
    expect(validateBatch(sampleBoard, batch([addNode('d', 'nope')]))[0]).toMatchObject({ code: 'missing_cluster' })
    expect(validateBatch(sampleBoard, batch([{ op: 'delete_edge', id: 'zz' }]))[0]).toMatchObject({ code: 'missing_edge' })
  })
  it('reports each structural problem with its op index', () => {
    const errs = validateBatch(sampleBoard, batch([edge('x', 'a', 'a'), { op: 'update_node', id: 'a', patch: { x: 5 } as never }]))
    expect(errs.map((e) => e.opIndex)).toEqual([0, 1])
  })
  it('allows loose nodes', () => {
    expect(validateBatch(sampleBoard, batch([addNode('d', null)]))).toEqual([])
  })
  it('rejects prerequisite cycles and points at the closing edge', () => {
    const errs = validateBatch(sampleBoard, batch([addNode('d'), edge('x', 'c', 'a', 'prerequisite of')]))
    expect(errs).toEqual([{ code: 'cycle', opIndex: 1, message: 'ordering edges form a cycle: a → b → c → a' }])
  })
  it('allows cycles in non-ordering edges', () => {
    expect(validateBatch(sampleBoard, batch([edge('x', 'c', 'a', 'used in')]))).toEqual([])
  })
  it('catches a new cycle on a board that already has one', () => {
    const withCycle: BoardSnapshot = {
      ...sampleBoard,
      nodes: [...sampleBoard.nodes, node('d'), node('f')],
      edges: [...sampleBoard.edges, { id: 'old', from: 'c', to: 'a', label: 'prerequisite of' }],
    }
    expect(validateBatch(withCycle, batch([edge('x', 'd', 'f', 'blocks'), edge('y', 'f', 'd', 'blocks')]))[0]?.code).toBe('cycle')
  })
  it('does not block edits on a board that is already invalid elsewhere', () => {
    const broken: BoardSnapshot = {
      ...sampleBoard,
      nodes: [...sampleBoard.nodes, node('orphan', 'gone')],
      edges: [...sampleBoard.edges, { id: 'loop', from: 'c', to: 'a', label: 'prerequisite of' }],
    }
    expect(validateBatch(broken, batch([{ op: 'update_node', id: 'a', patch: { title: 'Fine' } }]))).toEqual([])
  })
  it('accepts valid task fields', () => {
    const fields = { taskStatus: 'in_progress', priority: 'high', dueDate: '2026-12-20', assignees: ['u1'], checklist: [{ id: 'k', text: 'Do it', done: false }] } as const
    expect(validateBatch(sampleBoard, batch([addNode('t', 'c1', { kind: 'task', fields: { ...fields, assignees: [...fields.assignees], checklist: [...fields.checklist] } })]))).toEqual([])
  })
  it('enforces the op limit and world bounds', () => {
    const many: Op[] = Array.from({ length: LIMITS.maxOpsPerBatch + 1 }, (_, i) => addNode(`x${i}`))
    expect(validateBatch(sampleBoard, batch(many)).some((e) => e.code === 'limit_exceeded')).toBe(true)
    expect(validateBatch(sampleBoard, batch([{ op: 'move_nodes', moves: [{ id: 'a', x: 30000, y: 0 }] }]))).not.toEqual([])
  })
})

describe('validateBatch on untrusted input', () => {
  const malformed: [string, unknown][] = [
    ['a non-object batch', 'nope'],
    ['a batch without ops', { ...batch([]), ops: undefined }],
    ['a null op', batch([null as never])],
    ['update_node with a null patch', batch([{ op: 'update_node', id: 'a', patch: null } as never])],
    ['update_node without a patch', batch([{ op: 'update_node', id: 'a' } as never])],
    ['update_node with an empty patch', batch([{ op: 'update_node', id: 'a', patch: {} }])],
    ['update_cluster with a null patch', batch([{ op: 'update_cluster', id: 'c1', patch: null } as never])],
    ['a numeric title', batch([addNode('d', 'c1', { title: 42 as never })])],
    ['a quiz without options', batch([addNode('d', 'c1', { fields: { quiz: [{ q: '?', answer: 0 } as never] } })])],
    ['an out-of-range quiz answer', batch([addNode('d', 'c1', { fields: { quiz: [{ q: '?', options: ['a'], answer: 3 }] } })])],
    ['move_nodes without moves', batch([{ op: 'move_nodes' } as never])],
    ['a null move', batch([{ op: 'move_nodes', moves: [null] } as never])],
    ['a numeric edge label', batch([{ op: 'add_edge', id: 'x', from: 'a', to: 'c', label: 7 } as never])],
    ['a label outside the vocabulary', batch([{ op: 'add_edge', id: 'x', from: 'a', to: 'c', label: 'likes' } as never])],
    ['a custom edge without customLabel', batch([{ op: 'add_edge', id: 'x', from: 'a', to: 'c', label: 'custom' }])],
    ['a numeric id', batch([addNode(5 as never)])],
    ['an unknown op', batch([{ op: 'nuke' } as never])],
    ['delete_cluster without keepNodes', batch([{ op: 'delete_cluster', id: 'c1' } as never])],
    ['update_node with a bogus kind', batch([{ op: 'update_node', id: 'a', patch: { kind: 'x' as never } }])],
    ['update_node with an invalid fields value', batch([{ op: 'update_node', id: 'a', patch: { fields: { taskStatus: 'nope' as never } } }])],
    ['update_node with an id', batch([{ op: 'update_node', id: 'a', patch: { id: 'z' } as never }])],
    ['update_node removing the title', batch([{ op: 'update_node', id: 'a', patch: { title: null as never } }])],
    ['update_node setting status (private, not on the board)', batch([{ op: 'update_node', id: 'a', patch: { status: 'mastered' } as never }])],
    ['update_cluster far outside the world', batch([{ op: 'update_cluster', id: 'c1', patch: { x: 1e9 } }])],
    ['update_cluster with a bogus theme', batch([{ op: 'update_cluster', id: 'c1', patch: { theme: 'nope' as never } }])],
    ['a huge cluster', batch([{ op: 'update_cluster', id: 'c1', patch: { w: 1e12 } }])],
    ['add_cluster with an unknown field', batch([{ op: 'add_cluster', id: 'c9', name: 'X', theme: 'teal', x: 0, y: 0, w: 100, h: 100, extra: 1 } as never])],
    ['add_node with an unknown field', batch([{ ...addNode('d'), evil: 'x' } as never])],
    ['add_node with an unknown data key', batch([addNode('d', 'c1', { data: { evil: 'x' } as never })])],
    ['add_node with an unknown fields key', batch([addNode('d', 'c1', { fields: { evil: 1 } as never })])],
    ['numeric content', batch([addNode('d', 'c1', { data: { content: 123 as never } })])],
    ['an oversized takeaway', batch([addNode('d', 'c1', { data: { takeaway: 'x'.repeat(LIMITS.maxTakeawayLength + 1) } })])],
    ['a bad source page', batch([addNode('d', 'c1', { data: { sources: [{ fileId: 'f', page: 0 }] } })])],
    ['a source kind outside the list', batch([addNode('d', 'c1', { data: { sources: [{ fileId: 'f', kind: 'web' as never }] } })])],
    ['a source with an unknown key', batch([addNode('d', 'c1', { data: { sources: [{ fileId: 'f', evil: 1 } as never] } })])],
    ['an origin by someone else', batch([addNode('d', 'c1', { data: { origin: { by: 'user' as never, grounded: true } } })])],
    ['an origin without grounded', batch([addNode('d', 'c1', { data: { origin: { by: 'ai' } as never } })])],
    ['an origin with an unknown key', batch([addNode('d', 'c1', { data: { origin: { by: 'ai', grounded: false, evil: 1 } as never } })])],
    ['an origin with an empty message id', batch([addNode('d', 'c1', { data: { origin: { by: 'friend', messageId: '', grounded: false } } })])],
    ['update_node with an origin that is not an object', batch([{ op: 'update_node', id: 'a', patch: { origin: 'ai' as never } }])],
  ]
  it.each(malformed)('returns errors instead of throwing for %s', (_n, input) => {
    let errs: unknown
    expect(() => (errs = validateBatch(sampleBoard, input))).not.toThrow()
    expect((errs as unknown[]).length).toBeGreaterThan(0)
  })
  it('never throws even on a broken board', () => {
    expect(validateBatch(null as never, batch([addNode('d')])).length).toBeGreaterThan(0)
  })
})

describe('node size (K1)', () => {
  it('accepts w/h within bounds on add_node and keeps them', () => {
    const r = checkBatch(sampleBoard, batch([addNode('d', 'c1', { data: { w: 320, h: 200 } })]))
    expect(r.errors).toEqual([])
    if (r.ok) {
      const n = r.result.nodes.find((x) => x.id === 'd')
      expect(n?.w).toBe(320)
      expect(n?.h).toBe(200)
    }
  })
  it('accepts resize through update_node and removes with null', () => {
    const resized = applyOps(sampleBoard, [{ op: 'update_node', id: 'a', patch: { w: 500, h: 400 } }])
    expect(resized.nodes.find((n) => n.id === 'a')?.w).toBe(500)
    const cleared = applyOps(resized, [{ op: 'update_node', id: 'a', patch: { w: null, h: null } }])
    expect(cleared.nodes.find((n) => n.id === 'a')?.w).toBeUndefined()
    expect(cleared.nodes.find((n) => n.id === 'a')?.h).toBeUndefined()
  })
  it('accepts the exact bounds', () => {
    expect(validateBatch(sampleBoard, batch([addNode('d', 'c1', { data: { w: LIMITS.minNodeSize, h: LIMITS.maxNodeSize } })]))).toEqual([])
  })
  it('round-trips a resize', () => {
    roundTrip(sampleBoard, [{ op: 'update_node', id: 'b', patch: { w: 280, h: 160 } }])
  })
  it.each([
    ['too small', { w: LIMITS.minNodeSize - 1 }],
    ['too large', { h: LIMITS.maxNodeSize + 1 }],
    ['not a number', { w: 'big' as never }],
  ])('rejects a %s size on add_node', (_n, data) => {
    expect(validateBatch(sampleBoard, batch([addNode('d', 'c1', { data })])).length).toBeGreaterThan(0)
  })
  it('rejects an out-of-range size on update_node', () => {
    expect(validateBatch(sampleBoard, batch([{ op: 'update_node', id: 'a', patch: { w: 5 } }])).length).toBeGreaterThan(0)
  })
})

describe('cycle helpers', () => {
  it('findOrderingCycle finds blocks cycles and ignores other labels', () => {
    expect(findOrderingCycle([{ id: '1', from: 'x', to: 'y', label: 'blocks' }, { id: '2', from: 'y', to: 'x', label: 'blocks' }])).toEqual(['x', 'y', 'x'])
    expect(findOrderingCycle([{ id: '1', from: 'x', to: 'y', label: 'used in' }, { id: '2', from: 'y', to: 'x', label: 'used in' }])).toBeNull()
  })
  it('findCycleThrough only reports cycles through the given edges', () => {
    const old = [{ id: 'o1', from: 'p', to: 'q', label: 'blocks' as const }, { id: 'o2', from: 'q', to: 'p', label: 'blocks' as const }]
    const fresh = { id: 'n', from: 'x', to: 'y', label: 'blocks' as const }
    expect(findCycleThrough([...old, fresh], [fresh])).toBeNull()
  })
})

describe('large boards', () => {
  const N = 5000
  const chain: BoardSnapshot = {
    clusters: sampleBoard.clusters,
    nodes: Array.from({ length: N }, (_, i) => node(`n${i}`, 'c1', { x: i % 1000, y: Math.floor(i / 1000) })),
    edges: Array.from({ length: N - 1 }, (_, i) => ({ id: `e${i}`, from: `n${i}`, to: `n${i + 1}`, label: 'prerequisite of' as const })),
  }
  it('handles a 5000-node prerequisite chain without overflowing', () => {
    expect(findOrderingCycle(chain.edges)).toBeNull()
    expect(findOrderingCycle([...chain.edges, { id: 'z', from: `n${N - 1}`, to: 'n0', label: 'prerequisite of' }])?.length).toBe(N + 1)
    expect(validateBatch(chain, batch([edge('x', 'n0', 'n9', 'prerequisite of')]))).toEqual([])
    expect(validateBatch(chain, batch([edge('x', `n${N - 1}`, 'n0', 'prerequisite of')]))[0]?.code).toBe('cycle')
  })
  it('applies, inverts, and validates big batches quickly', () => {
    const moves = chain.nodes.map((n) => ({ id: n.id, x: n.x + 1, y: n.y }))
    const deletes: Op[] = chain.nodes.slice(0, 2000).map((n) => ({ op: 'delete_node', id: n.id }))
    const t0 = performance.now()
    roundTrip(chain, [{ op: 'move_nodes', moves }])
    roundTrip(chain, deletes)
    expect(validateBatch(chain, batch(deletes))).toEqual([])
    // CI runners take 1.1-1.6 s here; the bound only needs to catch a quadratic slowdown.
    expect(performance.now() - t0).toBeLessThan(5000)
  })
})

describe('dates (#10)', () => {
  const withDue = (dueDate: string) => batch([addNode('t', 'c1', { kind: 'task', fields: { dueDate } })])
  it.each(['1', 'December 2', '12/02/2026', '2026-12-02 10:00', '2026-02-31', '2026-13-01', '2026-1-5', '2025-02-29'])('rejects %s as a task date', (d) => {
    expect(validateBatch(sampleBoard, withDue(d)).length).toBeGreaterThan(0)
    expect(validateBatch(sampleBoard, batch([addNode('t', 'c1', { fields: { startDate: d } })])).length).toBeGreaterThan(0)
  })
  it.each(['2026-12-02', '2024-02-29', '2026-12-02T10:00:00Z', '2026-12-02T10:00+07:00'])('accepts %s as a task date', (d) => {
    expect(validateBatch(sampleBoard, withDue(d))).toEqual([])
  })
  it.each(['1', 'December 2', '12/02/2026', '2026-12-02 10:00', '2026-12-02', '2026-02-31T10:00:00Z', '2026-12-02T10:00:00'])('rejects createdAt %s', (d) => {
    expect(validateBatch(sampleBoard, batch([addNode('d')], { createdAt: d })).some((e) => /createdAt/.test(e.message))).toBe(true)
  })
  it.each(['2026-12-02T10:00:00Z', '2026-12-02T10:00:00.123Z', '2026-12-02T10:00:00+07:00', '2026-12-02T10:00-05:30'])('accepts createdAt %s', (d) => {
    expect(validateBatch(sampleBoard, batch([addNode('d')], { createdAt: d }))).toEqual([])
  })
})

describe('fields patch merge (#10)', () => {
  const task = node('t', 'c1', { kind: 'task', fields: { assignees: ['u1'], priority: 'high', dueDate: '2026-12-20' } })
  const board: BoardSnapshot = { ...sampleBoard, nodes: [...sampleBoard.nodes, task] }
  const fieldsOf = (g: BoardSnapshot) => g.nodes.find((n) => n.id === 't')!.fields
  it('patching one key keeps the others', () => {
    const g = applyOps(board, [{ op: 'update_node', id: 't', patch: { fields: { dueDate: '2026-12-31' } } }])
    expect(fieldsOf(g)).toStrictEqual({ assignees: ['u1'], priority: 'high', dueDate: '2026-12-31' })
  })
  it('null inside fields removes that key; fields: null removes all', () => {
    expect(fieldsOf(applyOps(board, [{ op: 'update_node', id: 't', patch: { fields: { priority: null } } }]))).toStrictEqual({ assignees: ['u1'], dueDate: '2026-12-20' })
    expect('fields' in applyOps(board, [{ op: 'update_node', id: 't', patch: { fields: null } }]).nodes.find((n) => n.id === 't')!).toBe(false)
  })
  it('removing the last key removes fields', () => {
    const one: BoardSnapshot = { ...sampleBoard, nodes: [...sampleBoard.nodes, node('t', 'c1', { fields: { priority: 'low' } })] }
    expect('fields' in applyOps(one, [{ op: 'update_node', id: 't', patch: { fields: { priority: null } } }]).nodes.find((n) => n.id === 't')!).toBe(false)
  })
  it.each<[string, Op[]]>([
    ['set one key', [{ op: 'update_node', id: 't', patch: { fields: { dueDate: '2026-12-31' } } }]],
    ['add a new key', [{ op: 'update_node', id: 't', patch: { fields: { taskStatus: 'todo' } } }]],
    ['remove one key', [{ op: 'update_node', id: 't', patch: { fields: { priority: null } } }]],
    ['remove all', [{ op: 'update_node', id: 't', patch: { fields: null } }]],
    ['set on a node without fields', [{ op: 'update_node', id: 'b', patch: { fields: { priority: 'low' } } }]],
    ['two patches in a row', [
      { op: 'update_node', id: 't', patch: { fields: { dueDate: '2026-12-31' } } },
      { op: 'update_node', id: 't', patch: { fields: { assignees: ['u2'], priority: null } } },
    ]],
  ])('undo restores exactly the previous fields: %s', (_n, ops) => roundTrip(board, ops))
  it('still rejects unknown keys and bad values inside a fields patch', () => {
    expect(validateBatch(board, batch([{ op: 'update_node', id: 't', patch: { fields: { evil: 1 } as never } }])).length).toBeGreaterThan(0)
    expect(validateBatch(board, batch([{ op: 'update_node', id: 't', patch: { fields: { dueDate: '12/31/2026' } } }])).length).toBeGreaterThan(0)
  })
})

describe('__proto__ in a fields patch (#38 review)', () => {
  // Parsed from a string: an object literal with __proto__ sets the prototype at creation and wouldn't reproduce it.
  const wire = (patch: string) => JSON.parse(`{"batchId":"b1","schemaVersion":1,"boardId":"bd","author":{"type":"user","id":"u"},"state":"applied","baseVersion":0,"createdAt":"2026-12-02T10:00:00Z","ops":[{"op":"update_node","id":"a","patch":${patch}}]}`)
  it('rejects __proto__ and other unknown keys inside a fields patch before applying', () => {
    for (const patch of [
      '{"fields":{"__proto__":{"taskStatus":"done","evil":"x"}}}',
      '{"fields":{"evil":1}}',
      '{"fields":{"taskStatus":"done","constructor":1}}',
    ]) {
      const r = checkBatch(sampleBoard, wire(patch))
      expect(r.ok).toBe(false)
      expect(r.errors[0].message).toMatch(/unknown field fields\./)
    }
  })
  it('rejects a fields patch that is not an object', () => {
    expect(validateBatch(sampleBoard, wire('{"fields":"x"}')).length).toBeGreaterThan(0)
    expect(validateBatch(sampleBoard, wire('{"fields":[1]}')).length).toBeGreaterThan(0)
  })
  it('applyOps on untrusted ops cannot set a prototype or add keys either', () => {
    const op = JSON.parse('{"op":"update_node","id":"a","patch":{"fields":{"__proto__":{"taskStatus":"done","evil":"x"},"priority":"low"}}}')
    const out = applyOps(sampleBoard, [op]).nodes.find((n) => n.id === 'a')!
    expect(Object.getPrototypeOf(out.fields)).toBe(Object.prototype)
    expect((out.fields as Record<string, unknown>).taskStatus).toBeUndefined()
    expect((out.fields as Record<string, unknown>).evil).toBeUndefined()
    expect(out.fields).toStrictEqual({ quiz: [{ q: '?', options: ['x', 'y'], answer: 1 }], priority: 'low' })
    const top = JSON.parse('{"op":"update_node","id":"a","patch":{"__proto__":{"title":"pwn"},"takeaway":"ok"}}')
    const n = applyOps(sampleBoard, [top]).nodes.find((x) => x.id === 'a')!
    expect(n.title).toBe('Node a')
    expect(n.takeaway).toBe('ok')
  })
  it('valid fields patches from a JSON string still work and agree after a round trip', () => {
    const b = wire('{"fields":{"priority":"high"}}')
    const r = checkBatch(sampleBoard, b)
    expect(r.ok).toBe(true)
    if (r.ok) {
      const a = r.result.nodes.find((n) => n.id === 'a')!
      expect(JSON.parse(JSON.stringify(a))).toStrictEqual(a)
    }
  })
})

describe('node origin and source kinds (C2.5)', () => {
  it('accepts an origin and source kinds on a new node, and keeps them on the board', () => {
    const data = { sources: [{ fileId: 'f1', page: 2, kind: 'file' as const }], origin: { by: 'ai' as const, grounded: true } }
    const r = checkBatch(sampleBoard, batch([addNode('d', 'c1', { data })]))
    expect(r.errors).toEqual([])
    if (r.ok) expect(r.result.nodes.find((n) => n.id === 'd')).toMatchObject(data)
  })
  it('accepts every source kind and both origins', () => {
    for (const kind of ['file', 'note', 'ai', 'external'] as const) {
      expect(validateBatch(sampleBoard, batch([addNode('d', 'c1', { data: { sources: [{ fileId: 'f1', kind }] } })]))).toEqual([])
    }
    for (const origin of [{ by: 'friend', messageId: 'm1', grounded: false }, { by: 'ai', grounded: true }] as const) {
      expect(validateBatch(sampleBoard, batch([addNode('d', 'c1', { data: { origin } })]))).toEqual([])
    }
  })
  it('removes an origin with null, and the undo puts it back', () => {
    const board: BoardSnapshot = { ...sampleBoard, nodes: [...sampleBoard.nodes, node('d', 'c1', { origin: { by: 'friend', grounded: false } })] }
    const ops: Op[] = [{ op: 'update_node', id: 'd', patch: { origin: null } }]
    expect(applyOps(board, ops).nodes.find((n) => n.id === 'd')).not.toHaveProperty('origin')
    roundTrip(board, ops)
  })
})
