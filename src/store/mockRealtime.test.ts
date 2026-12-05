import { describe, expect, it } from 'vitest'
import type { Op, OpBatch } from '../shared/ops'
import type { PresenceSelf } from '../shared/realtime'
import { sampleBoard } from '../shared/fixtures/sampleBoard'
import { createBoardStore, type BoardStore } from './boardStore'
import { createLocalBoardApi } from './localBoardApi'
import { createMockRealtime } from './mockRealtime'

const addNode = (id: string): Op => ({ op: 'add_node', id, clusterId: 'c1', kind: 'concept', title: `Node ${id}`, x: 10, y: 10 })
const batch = (ops: Op[], author = 'teammate'): OpBatch => ({
  batchId: `rt-${Math.random()}`, schemaVersion: 1, boardId: 'b', author: { type: 'user', id: author },
  ops, state: 'applied', baseVersion: 0, createdAt: new Date().toISOString(),
})
const me = (userId: string): PresenceSelf => ({ userId, displayName: userId })

describe('mock realtime channel', () => {
  it('delivers ops to every member of the board', () => {
    const rt = createMockRealtime()
    const got: number[] = []
    rt.joinBoard('b', me('u1'), { onOps: ({ version }) => got.push(version) })
    rt.joinBoard('b', me('u2'), { onOps: ({ version }) => got.push(version) })
    rt.broadcastOps('b', { batch: batch([addNode('x')]), version: 1 })
    expect(got).toEqual([1, 1])
  })

  it('announces presence with a derived colour on join', () => {
    const rt = createMockRealtime()
    let people: { userId: string; color: string }[] = []
    rt.joinBoard('b', me('u1'), { onPresence: (p) => (people = p) })
    expect(people).toHaveLength(1)
    expect(people[0].color).toMatch(/^#/)
  })

  it('sends a cursor to others but not back to the sender', () => {
    const rt = createMockRealtime()
    let mine = 0
    let theirs = 0
    const ch = rt.joinBoard('b', me('u1'), { onCursor: () => mine++ })
    rt.joinBoard('b', me('u2'), { onCursor: () => theirs++ })
    ch.sendCursor({ x: 5, y: 6 })
    expect(mine).toBe(0)
    expect(theirs).toBe(1)
  })

  it('stops delivering and updates presence after leave', () => {
    const rt = createMockRealtime()
    let count = 0
    let roster = 0
    const ch = rt.joinBoard('b', me('u1'), { onOps: () => count++ })
    rt.joinBoard('b', me('u2'), { onPresence: (p) => (roster = p.length) })
    ch.leave()
    expect(roster).toBe(1)
    rt.broadcastOps('b', { batch: batch([addNode('y')]), version: 2 })
    expect(count).toBe(0)
  })
})

describe('two clients on one board (U25-A end to end)', () => {
  it('a save in one store shows up in the other, without undo pollution', async () => {
    const api = createLocalBoardApi({ b: { snapshot: sampleBoard } })
    const data = await api.boards.get('b')
    const a: BoardStore = createBoardStore(api, 'b', { snapshot: data.snapshot, version: data.version })
    const b: BoardStore = createBoardStore(api, 'b', { snapshot: data.snapshot, version: data.version })
    const rt = createMockRealtime()
    rt.joinBoard('b', me('a'), { onOps: ({ batch: bt, version }) => a.applyRemote(bt, version) })
    rt.joinBoard('b', me('b'), { onOps: ({ batch: bt, version }) => b.applyRemote(bt, version) })

    let bUndoCalls = 0
    b.onCommit(() => bUndoCalls++)

    const r = a.commit([addNode('fromA')])
    expect(r.ok).toBe(true)
    await a.flush()
    rt.broadcastOps('b', { batch: { ...batch([addNode('fromA')], 'me'), batchId: (r as { ok: true; batchId: string }).batchId }, version: a.getVersion() })

    expect(b.getSnapshot().nodes.map((n) => n.id)).toContain('fromA')
    expect(bUndoCalls).toBe(0)
  })
})

describe('cross-tab mock realtime (BroadcastChannel)', () => {
  it('carries ops, cursors and presence between two channel instances', () => {
    // Minimal in-process BroadcastChannel stub: instances on the same name share a bus.
    const buses = new Map<string, Set<{ onmessage: ((e: { data: unknown }) => void) | null }>>()
    class FakeBC {
      onmessage: ((e: { data: unknown }) => void) | null = null
      constructor(public name: string) {
        let s = buses.get(name)
        if (!s) buses.set(name, (s = new Set()))
        s.add(this)
      }
      postMessage(data: unknown) {
        for (const peer of buses.get(this.name) ?? []) if (peer !== this) peer.onmessage?.({ data })
      }
      close() { buses.get(this.name)?.delete(this) }
    }
    const g = globalThis as { BroadcastChannel?: unknown }
    const prev = g.BroadcastChannel
    g.BroadcastChannel = FakeBC as unknown as typeof BroadcastChannel
    try {
      const tabA = createMockRealtime(true)
      const tabB = createMockRealtime(true)
      let bOps = 0
      let bRoster = 0
      tabB.joinBoard('b', me('b-user'), { onOps: () => bOps++, onPresence: (p) => (bRoster = p.length) })
      const chA = tabA.joinBoard('b', me('a-user'), {})
      // B should now see A in its roster (A announced on join).
      expect(bRoster).toBeGreaterThanOrEqual(2)
      // A saves; B receives the ops.
      tabA.broadcastOps('b', { batch: batch([addNode('x')], 'a-user'), version: 1 })
      expect(bOps).toBe(1)
      chA.leave()
    } finally {
      g.BroadcastChannel = prev as typeof BroadcastChannel
    }
  })
})
