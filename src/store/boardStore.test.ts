import { describe, expect, it, vi } from 'vitest'
import { applyOps, type Op, type OpBatch } from '../shared/ops'
import type { ApiError } from '../shared/api'
import type { BoardSnapshot } from '../shared/types'
import { demoBoard } from '../shared/fixtures/demoBoard'
import { sampleBoard } from '../shared/fixtures/sampleBoard'
import { createBoardStore, loadBoardStore, type BoardApi } from './boardStore'
import { createLocalBoardApi } from './localBoardApi'
import { createProgressStore } from './progressStore'
import { toViewGraph, unlockedClusters } from './view'

const addNode = (id: string, clusterId: string | null = 'c1'): Op => ({ op: 'add_node', id, clusterId, kind: 'concept', title: `Node ${id}`, x: 10, y: 10 })
const norm = (g: BoardSnapshot) => JSON.stringify({
  c: [...g.clusters].sort((a, b) => a.id.localeCompare(b.id)),
  n: [...g.nodes].sort((a, b) => a.id.localeCompare(b.id)),
  e: [...g.edges].sort((a, b) => a.id.localeCompare(b.id)),
})
let seq = 0
const ids = () => `id-${++seq}`

async function setup(board: BoardSnapshot = sampleBoard) {
  const api = createLocalBoardApi({ b: { snapshot: board } })
  const { store } = await loadBoardStore(api, 'b', { newId: ids, retryDelay: () => 0 })
  return { api, store }
}

describe('BoardStore', () => {
  it('applies a valid commit locally at once and persists it', async () => {
    const { api, store } = await setup()
    const listener = vi.fn()
    store.subscribe(listener)
    const r = store.commit([addNode('d')])
    expect(r.ok).toBe(true)
    expect(store.getSnapshot().nodes.map((n) => n.id)).toContain('d')
    expect(listener).toHaveBeenCalled()
    expect(store.getSaveStatus()).toBe('saving')
    await store.flush()
    expect(store.getSaveStatus()).toBe('saved')
    const saved = await api.boards.get('b')
    expect(saved.version).toBe(1)
    expect(norm(saved.snapshot)).toBe(norm(store.getSnapshot()))
  })

  it('rejects invalid batches and leaves the board untouched', async () => {
    const { store } = await setup()
    const before = store.getSnapshot()
    const cases: Op[][] = [
      [{ op: 'add_edge', id: 'x', from: 'a', to: 'ghost', label: 'used in' }], // edge to a missing node
      [addNode('a')], // duplicate id
      [{ op: 'add_edge', id: 'x', from: 'c', to: 'a', label: 'prerequisite of' }], // prerequisite cycle
      [addNode('d'), { op: 'add_edge', id: 'y', from: 'd', to: 'e', label: 'blocks' }], // whole batch fails
    ]
    for (const ops of cases) {
      const r = store.commit(ops)
      expect(r.ok).toBe(false)
      expect(store.getSnapshot()).toBe(before)
    }
    expect(store.getSaveStatus()).toBe('saved')
  })

  it('sends batches one at a time with the right baseVersion and new ids', async () => {
    const sent: OpBatch[] = []
    const inner = createLocalBoardApi({ b: { snapshot: sampleBoard } })
    const api: BoardApi = { boards: { ...inner.boards, submitOps: (b) => (sent.push(b), inner.boards.submitOps(b)) } }
    const { store } = await loadBoardStore(api, 'b', { newId: ids })
    store.commit([addNode('d')])
    store.commit([addNode('e')])
    store.commit([{ op: 'move_nodes', moves: [{ id: 'd', x: 50, y: 60 }] }])
    await store.flush()
    expect(sent.map((b) => b.baseVersion)).toEqual([0, 1, 2])
    expect(new Set(sent.map((b) => b.batchId)).size).toBe(3)
    expect(sent.every((b) => b.state === 'applied' && b.boardId === 'b')).toBe(true)
  })

  it('refetches when other edits landed in between, keeping both', async () => {
    const { api, store } = await setup()
    // Someone else edits the board directly on the server.
    await api.boards.submitOps({ batchId: 'other', schemaVersion: 1, boardId: 'b', author: { type: 'user', id: 'eve' }, ops: [addNode('eve')], state: 'applied', baseVersion: 0, createdAt: new Date().toISOString() })
    store.commit([addNode('mine')])
    await store.flush()
    const ids = store.getSnapshot().nodes.map((n) => n.id)
    expect(ids).toEqual(expect.arrayContaining(['eve', 'mine']))
    expect(norm(store.getSnapshot())).toBe(norm((await api.boards.get('b')).snapshot))
  })

  it('on conflict, refetches and drops a batch that no longer applies', async () => {
    const { api, store } = await setup()
    const errors: string[] = []
    store.onError((m) => errors.push(m))
    await api.boards.submitOps({ batchId: 'del', schemaVersion: 1, boardId: 'b', author: { type: 'user', id: 'eve' }, ops: [{ op: 'delete_node', id: 'a' }], state: 'applied', baseVersion: 0, createdAt: new Date().toISOString() })
    store.commit([{ op: 'move_nodes', moves: [{ id: 'a', x: 1, y: 1 }] }]) // 'a' is gone on the server
    await store.flush()
    expect(store.getSnapshot().nodes.find((n) => n.id === 'a')).toBeUndefined()
    expect(errors).toHaveLength(1)
    expect(norm(store.getSnapshot())).toBe(norm((await api.boards.get('b')).snapshot))
  })

  it('drops a batch the server rejects as invalid and shows an error', async () => {
    const inner = createLocalBoardApi({ b: { snapshot: sampleBoard } })
    const forbidden: ApiError = { kind: 'api_error', code: 'forbidden', message: 'viewers cannot edit', retryable: false }
    const api: BoardApi = { boards: { ...inner.boards, submitOps: () => Promise.reject(forbidden) } }
    const { store } = await loadBoardStore(api, 'b', { newId: ids })
    const errors: string[] = []
    store.onError((m) => errors.push(m))
    store.commit([addNode('d')])
    await store.flush()
    expect(store.getSnapshot().nodes.find((n) => n.id === 'd')).toBeUndefined()
    expect(store.getSaveStatus()).toBe('error')
    expect(errors[0]).toMatch(/viewers cannot edit/)
  })

  it('keeps edits while offline and retries with the same batch id', async () => {
    const inner = createLocalBoardApi({ b: { snapshot: sampleBoard } })
    let fail = 2
    const tried: string[] = []
    const offline: ApiError = { kind: 'api_error', code: 'offline', message: 'offline', retryable: true }
    const api: BoardApi = {
      boards: { ...inner.boards, submitOps: (b) => (tried.push(b.batchId), fail-- > 0 ? Promise.reject(offline) : inner.boards.submitOps(b)) },
    }
    const { store } = await loadBoardStore(api, 'b', { newId: ids, retryDelay: () => 0 })
    const statuses: string[] = []
    store.subscribeSaveStatus((s) => statuses.push(s))
    store.commit([addNode('d')])
    expect(store.getSnapshot().nodes.find((n) => n.id === 'd')).toBeDefined()
    await store.flush()
    expect(statuses).toContain('offline')
    expect(store.getSaveStatus()).toBe('saved')
    expect(new Set(tried).size).toBe(1)
    expect((await inner.boards.get('b')).version).toBe(1)
  })

  it('a re-send answered with a later version refetches and keeps the other user\'s edit', async () => {
    const inner = createLocalBoardApi({ b: { snapshot: sampleBoard } })
    let first = true
    const offline: ApiError = { kind: 'api_error', code: 'offline', message: 'offline', retryable: true }
    // The server applies Alice's first send, but the response is lost.
    const api: BoardApi = {
      boards: {
        ...inner.boards,
        submitOps: async (b) => {
          const r = await inner.boards.submitOps(b)
          if (first) { first = false; throw offline }
          return r
        },
      },
    }
    const { store: alice } = await loadBoardStore(api, 'b', { newId: ids, retryDelay: () => 0 })
    // Bob saves first (v1); Alice's batch (baseVersion 0) is then applied as v2.
    await inner.boards.submitOps({ batchId: 'bob-1', schemaVersion: 1, boardId: 'b', author: { type: 'user', id: 'bob' }, ops: [addNode('bob')], state: 'applied', baseVersion: 0, createdAt: new Date().toISOString() })
    alice.commit([addNode('alice')])
    await alice.flush()
    expect(alice.getSnapshot().nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['alice', 'bob']))
    alice.commit([addNode('alice2')])
    await alice.flush()
    expect(norm(alice.getSnapshot())).toBe(norm((await inner.boards.get('b')).snapshot))
    expect(alice.getSnapshot().nodes.some((n) => n.id === 'bob')).toBe(true)
  })

  it('a re-send answered with exactly baseVersion + 1 skips the refetch', async () => {
    const inner = createLocalBoardApi({ b: { snapshot: sampleBoard } })
    let first = true
    let gets = 0
    const offline: ApiError = { kind: 'api_error', code: 'offline', message: 'offline', retryable: true }
    const api: BoardApi = {
      boards: {
        ...inner.boards,
        get: (id) => (gets++, inner.boards.get(id)),
        submitOps: async (b) => {
          const r = await inner.boards.submitOps(b)
          if (first) { first = false; throw offline }
          return r
        },
      },
    }
    const { store } = await loadBoardStore(api, 'b', { newId: ids, retryDelay: () => 0 })
    store.commit([addNode('d')])
    await store.flush()
    expect(gets).toBe(1) // only the initial load
    expect(store.getSnapshot().nodes.some((n) => n.id === 'd')).toBe(true)
  })

  it('a failed refetch after a successful save leaves the base version alone and retries the refetch first', async () => {
    const inner = createLocalBoardApi({ b: { snapshot: sampleBoard } })
    const offline: ApiError = { kind: 'api_error', code: 'offline', message: 'offline', retryable: true }
    let failGets = 0
    const sentBase: number[] = []
    const api: BoardApi = {
      boards: {
        ...inner.boards,
        get: (id) => (failGets > 0 ? (failGets--, Promise.reject(offline)) : inner.boards.get(id)),
        submitOps: (b) => (sentBase.push(b.baseVersion), inner.boards.submitOps(b)),
      },
    }
    const { store } = await loadBoardStore(api, 'b', { newId: ids, retryDelay: () => 0 })
    await inner.boards.submitOps({ batchId: 'bob-1', schemaVersion: 1, boardId: 'b', author: { type: 'user', id: 'bob' }, ops: [addNode('bob')], state: 'applied', baseVersion: 0, createdAt: new Date().toISOString() })
    failGets = 2
    store.commit([addNode('mine')]) // saves as v2, version jumped, refetch fails twice
    await store.flush()
    store.commit([addNode('mine2')])
    await store.flush()
    expect(sentBase).toEqual([0, 2]) // the second batch uses the refetched version, not a guessed one
    expect(norm(store.getSnapshot())).toBe(norm((await inner.boards.get('b')).snapshot))
    expect(store.getSnapshot().nodes.some((n) => n.id === 'bob')).toBe(true)
  })

  it('reports each local commit with the board before and after (for undo)', async () => {
    const { store } = await setup()
    const seen: { before: BoardSnapshot; after: BoardSnapshot; ops: Op[] }[] = []
    store.onCommit((c) => seen.push(c))
    const before = store.getSnapshot()
    store.commit([addNode('d')])
    expect(seen).toHaveLength(1)
    expect(seen[0].before).toBe(before)
    expect(seen[0].after).toBe(store.getSnapshot())
  })

  it('random edit sequences: local board equals the server board after flush, and every batch was valid', async () => {
    for (let run = 0; run < 20; run++) {
      let rnd = run * 9301 + 49297
      const rand = (n: number) => ((rnd = (rnd * 9301 + 49297) % 233280) / 233280) * n | 0
      const { api, store } = await setup(demoBoard)
      for (let k = 0; k < 25; k++) {
        const nodes = store.getSnapshot().nodes
        const pick = nodes[rand(nodes.length)]
        const choice = rand(4)
        const ops: Op[] =
          choice === 0 ? [addNode(`r${run}-${k}`, 'c1')]
          : choice === 1 && pick ? [{ op: 'move_nodes', moves: [{ id: pick.id, x: rand(2000), y: rand(1500) }] }]
          : choice === 2 && pick ? [{ op: 'delete_node', id: pick.id }]
          : pick ? [{ op: 'update_node', id: pick.id, patch: { title: `T${k}` } }] : [addNode(`r${run}-${k}`)]
        const before = store.getSnapshot()
        const r = store.commit(ops)
        if (r.ok) expect(norm(store.getSnapshot())).toBe(norm(applyOps(before, ops)))
        else expect(store.getSnapshot()).toBe(before)
      }
      await store.flush()
      expect(norm(store.getSnapshot())).toBe(norm((await api.boards.get('b')).snapshot))
    }
  })
})

describe('ProgressStore', () => {
  it('saves through setProgress and rolls back on failure', async () => {
    const calls: string[] = []
    let ok = true
    const api: BoardApi = { boards: { ...createLocalBoardApi({}).boards, setProgress: async (_b, n, s) => { calls.push(`${n}:${s}`); if (!ok) throw new Error('x') } } }
    const errors: string[] = []
    const p = createProgressStore(api, 'b', { a: 'learning' }, (m) => errors.push(m))
    p.set('a', 'mastered')
    expect(p.get().a).toBe('mastered')
    ok = false
    p.set('b', 'learning')
    await new Promise((r) => setTimeout(r, 0))
    expect(p.get().b).toBeUndefined()
    expect(calls).toEqual(['a:mastered', 'b:learning'])
    expect(errors).toHaveLength(1)
  })
})

describe('view model', () => {
  it('derives fog of war from progress like the prototype did', () => {
    expect([...unlockedClusters(demoBoard, {})].sort()).toEqual(['c1'])
    expect([...unlockedClusters(demoBoard, { n1: 'mastered' })].sort()).toEqual(['c1', 'c2'])
    expect(unlockedClusters(demoBoard, { n10: 'learning' }).has('c4')).toBe(true)
  })

  it('joins progress, comments, quiz, custom labels, and drag positions', () => {
    const v = toViewGraph(demoBoard, { n1: 'mastered' }, { n1: 'learning' }, { n1: [{ author: 'R', text: 'hi' }] }, new Map([['n2', { x: 1, y: 2 }]]))
    const n1 = v.nodes.find((n) => n.id === 'n1')!
    expect(n1).toMatchObject({ status: 'mastered', teamStatus: 'learning', comments: [{ text: 'hi' }] })
    expect(n1.quiz?.answer).toBe(1)
    expect(v.nodes.find((n) => n.id === 'n2')).toMatchObject({ x: 1, y: 2, status: 'new' })
    expect(v.edges.some((e) => e.label === 'evaluated by')).toBe(true)
  })
})

describe('demo board fixture', () => {
  it('is a valid board', () => {
    const api = createLocalBoardApi({ b: { snapshot: { clusters: [], nodes: [], edges: [] } } })
    const ops: Op[] = [
      ...demoBoard.clusters.map((c): Op => ({ op: 'add_cluster', ...c })),
      ...demoBoard.nodes.map(({ id, clusterId, kind, title, x, y, fields, ...data }): Op => ({ op: 'add_node', id, clusterId, kind, title, x, y, data, ...(fields ? { fields } : {}) })),
      ...demoBoard.edges.map((e): Op => ({ op: 'add_edge', ...e })),
    ]
    return expect(api.boards.submitOps({ batchId: 'x', schemaVersion: 1, boardId: 'b', author: { type: 'import', id: 'i' }, ops, state: 'applied', baseVersion: 0, createdAt: new Date().toISOString() })).resolves.toMatchObject({ version: 1 })
  })

  it('createBoardStore works without the API for reads', () => {
    const store = createBoardStore(createLocalBoardApi({}), 'x', { snapshot: demoBoard, version: 0 })
    expect(store.getSnapshot()).toBe(demoBoard)
  })
})

describe('applyRemote (U25-A: teammates\' live edits)', () => {
  const remoteBatch = (ops: Op[], extra: Partial<OpBatch> = {}): OpBatch => ({
    batchId: `remote-${++seq}`, schemaVersion: 1, boardId: 'b', author: { type: 'user', id: 'teammate' },
    ops, state: 'applied', baseVersion: 0, createdAt: new Date().toISOString(), ...extra,
  })

  it('applies the next-version remote batch into the confirmed snapshot', async () => {
    const { store } = await setup()
    store.applyRemote(remoteBatch([addNode('remote1')]), 1)
    expect(store.getVersion()).toBe(1)
    expect(store.getSnapshot().nodes.map((n) => n.id)).toContain('remote1')
  })

  it('does NOT add a remote edit to undo history (onCommit is not called)', async () => {
    const { store } = await setup()
    const onCommit = vi.fn()
    store.onCommit(onCommit)
    store.applyRemote(remoteBatch([addNode('remote2')]), 1)
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('ignores the store\'s own batch echoed back', async () => {
    const { api, store } = await setup()
    const r = store.commit([addNode('mine')])
    expect(r.ok).toBe(true)
    await store.flush()
    const confirmed = await api.boards.get('b')
    // The channel echoes our own saved batch; it must be a no-op (no throw, no double-apply).
    store.applyRemote({ ...remoteBatch([addNode('mine')]), batchId: (r as { ok: true; batchId: string }).batchId }, confirmed.version)
    expect(store.getSnapshot().nodes.filter((n) => n.id === 'mine')).toHaveLength(1)
  })

  it('refetches the whole board on a version gap (cut line)', async () => {
    const { api, store } = await setup()
    const getSpy = vi.spyOn(api.boards, 'get')
    // Jump from version 0 straight to 3: a gap, so we refetch instead of applying out of order.
    store.applyRemote(remoteBatch([addNode('gap')]), 3)
    await store.flush()
    expect(getSpy).toHaveBeenCalled()
    expect(store.getVersion()).toBe(0) // local API never advanced; refetch re-reads the same board
  })

  it('keeps local pending edits on top of a remote edit (rebase)', async () => {
    const { store } = await setup()
    store.commit([addNode('mine-pending')]) // in flight / pending
    store.applyRemote(remoteBatch([addNode('theirs')]), 1)
    const ids2 = store.getSnapshot().nodes.map((n) => n.id)
    expect(ids2).toContain('theirs')
    expect(ids2).toContain('mine-pending')
    await store.flush()
  })

  it('ignores a stale remote version', async () => {
    const { store } = await setup()
    store.applyRemote(remoteBatch([addNode('v1')]), 1)
    store.applyRemote(remoteBatch([addNode('stale')]), 1) // same version again
    expect(store.getSnapshot().nodes.filter((n) => n.id === 'stale')).toHaveLength(0)
  })
})
