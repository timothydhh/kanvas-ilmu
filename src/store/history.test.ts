import { describe, expect, it } from 'vitest'
import type { Op } from '../shared/ops'
import type { BoardSnapshot } from '../shared/types'
import { demoBoard } from '../shared/fixtures/demoBoard'
import { sampleBoard } from '../shared/fixtures/sampleBoard'
import { loadBoardStore } from './boardStore'
import { createLocalBoardApi } from './localBoardApi'
import { createHistory } from './history'

/** Key-order independent: patches that remove and re-add a field change key order, not content. */
const stable = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])])) : v
const norm = (g: BoardSnapshot) => JSON.stringify(stable({
  c: [...g.clusters].sort((a, b) => a.id.localeCompare(b.id)),
  n: [...g.nodes].sort((a, b) => a.id.localeCompare(b.id)),
  e: [...g.edges].sort((a, b) => a.id.localeCompare(b.id)),
}))
const addNode = (id: string): Op => ({ op: 'add_node', id, clusterId: 'c1', kind: 'concept', title: id, x: 10, y: 10 })
let n = 0
async function setup(board = sampleBoard, limit?: number) {
  const api = createLocalBoardApi({ b: { snapshot: board } })
  const { store } = await loadBoardStore(api, 'b', { newId: () => `b${++n}`, retryDelay: () => 0 })
  const dropped: string[] = []
  const history = createHistory(store, { limit, onDropped: (m) => dropped.push(m) })
  return { api, store, history, dropped }
}

describe('history', () => {
  it('undo restores the board before the action, redo re-applies it', async () => {
    const { store, history } = await setup()
    const s0 = store.getSnapshot()
    store.commit([addNode('d'), { op: 'add_edge', id: 'x', from: 'a', to: 'd', label: 'used in' }])
    const s1 = store.getSnapshot()
    expect(history.undo()).toBe(true)
    expect(norm(store.getSnapshot())).toBe(norm(s0))
    expect(history.redo()).toBe(true)
    expect(norm(store.getSnapshot())).toBe(norm(s1))
  })

  it('a drag is one step', async () => {
    const { store, history } = await setup()
    store.commit([{ op: 'move_nodes', moves: [{ id: 'a', x: 500, y: 500 }] }])
    expect(history.getState().size).toBe(1)
    history.undo()
    expect(store.getSnapshot().nodes.find((x) => x.id === 'a')).toMatchObject({ x: 50, y: 80 })
  })

  it('a new edit clears redo', async () => {
    const { store, history } = await setup()
    store.commit([addNode('d')])
    history.undo()
    expect(history.getState().canRedo).toBe(true)
    store.commit([addNode('e')])
    expect(history.getState().canRedo).toBe(false)
  })

  it('keeps at most the limit', async () => {
    const { store, history } = await setup(sampleBoard, 50)
    for (let i = 0; i < 60; i++) store.commit([addNode(`n${i}`)])
    expect(history.getState().size).toBe(50)
    let undone = 0
    while (history.undo()) undone++
    expect(undone).toBe(50)
    expect(store.getSnapshot().nodes.some((x) => x.id === 'n9')).toBe(true)
    expect(store.getSnapshot().nodes.some((x) => x.id === 'n10')).toBe(false)
  })

  it('drops a step whose inverse no longer applies instead of corrupting the board', async () => {
    const { api, store, history, dropped } = await setup()
    store.commit([{ op: 'update_node', id: 'c', patch: { title: 'Renamed' } }])
    await store.flush()
    // Another user deletes 'c' on the server.
    const { store: other } = await loadBoardStore(api, 'b', { newId: () => `o${++n}` })
    other.commit([{ op: 'delete_node', id: 'c' }])
    await other.flush()
    // Our next save sees the version jump and refetches, so 'c' is gone locally too.
    store.commit([addNode('d')])
    await store.flush()
    expect(store.getSnapshot().nodes.some((x) => x.id === 'c')).toBe(false)
    expect(history.undo()).toBe(true) // removes 'd'
    const before = store.getSnapshot()
    expect(history.undo()).toBe(false) // the rename of 'c' can't be undone
    expect(store.getSnapshot()).toBe(before)
    expect(dropped).toEqual(["Can't undo that: the board changed since"])
    expect(history.getState().canUndo).toBe(false)
  })

  it('undo and redo are saved like normal edits', async () => {
    const { api, store, history } = await setup()
    store.commit([addNode('d')])
    history.undo()
    await store.flush()
    const saved = await api.boards.get('b')
    expect(saved.version).toBe(2)
    expect(saved.snapshot.nodes.some((x) => x.id === 'd')).toBe(false)
  })

  it('random action sequences: undoing everything returns to the start; redoing everything returns to the end', async () => {
    for (let run = 0; run < 15; run++) {
      let rnd = run * 7919 + 13
      const rand = (k: number) => (((rnd = (rnd * 9301 + 49297) % 233280) / 233280) * k) | 0
      const { store, history } = await setup(demoBoard)
      const start = store.getSnapshot()
      for (let k = 0; k < 30; k++) {
        const nodes = store.getSnapshot().nodes
        const pick = nodes[rand(nodes.length)]
        const c = rand(5)
        const ops: Op[] =
          c === 0 || !pick ? [addNode(`r${run}-${k}`)]
          : c === 1 ? [{ op: 'move_nodes', moves: [{ id: pick.id, x: rand(2000), y: rand(1500) }] }]
          : c === 2 ? [{ op: 'delete_node', id: pick.id }]
          : c === 3 ? [{ op: 'update_node', id: pick.id, patch: { title: `T${k}`, takeaway: null } }]
          : [{ op: 'update_cluster', id: 'c1', patch: { w: 400 + rand(800) } }]
        store.commit(ops)
      }
      const end = store.getSnapshot()
      while (history.undo());
      expect(norm(store.getSnapshot())).toBe(norm(start))
      while (history.redo());
      expect(norm(store.getSnapshot())).toBe(norm(end))
    }
  })
})
