/**
 * Undo / redo for one BoardStore (A0.2). One user action = one batch = one
 * step. Undo commits the inverse ops (from invertOps) as a new batch, so it
 * is saved and synced like any edit. If the board changed underneath (e.g.
 * another user deleted the node), the inverse fails validation and that step
 * is dropped instead of corrupting the board.
 */
import { invertOps, type Op } from '../shared/ops'
import type { BoardStore } from './boardStore'

export const HISTORY_LIMIT = 50

interface Entry {
  ops: Op[]
  inverse: Op[]
}

export interface History {
  undo(): boolean
  redo(): boolean
  getState(): { canUndo: boolean; canRedo: boolean; size: number }
  subscribe(listener: () => void): () => void
  dispose(): void
}

export function createHistory(store: BoardStore, opts: { limit?: number; onDropped?: (m: string) => void } = {}): History {
  const limit = opts.limit ?? HISTORY_LIMIT
  let past: Entry[] = []
  let future: Entry[] = []
  let replaying = false
  let state = { canUndo: false, canRedo: false, size: 0 }
  const listeners = new Set<() => void>()
  const emit = () => {
    state = { canUndo: past.length > 0, canRedo: future.length > 0, size: past.length }
    listeners.forEach((l) => l())
  }

  const unsubscribe = store.onCommit(({ ops, before }) => {
    if (replaying) return
    past.push({ ops, inverse: invertOps(before, ops) })
    if (past.length > limit) past = past.slice(past.length - limit)
    future = []
    emit()
  })

  const replay = (ops: Op[]) => {
    replaying = true
    try {
      return store.commit(ops)
    } finally {
      replaying = false
    }
  }

  return {
    undo() {
      const e = past.pop()
      if (!e) return false
      const r = replay(e.inverse)
      if (r.ok) future.push(e)
      else opts.onDropped?.("Can't undo that: the board changed since")
      emit()
      return r.ok
    },
    redo() {
      const e = future.pop()
      if (!e) return false
      const before = store.getSnapshot()
      const r = replay(e.ops)
      if (r.ok) past.push({ ops: e.ops, inverse: invertOps(before, e.ops) })
      else opts.onDropped?.("Can't redo that: the board changed since")
      emit()
      return r.ok
    },
    getState: () => state,
    subscribe(l) {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    dispose() {
      unsubscribe()
      listeners.clear()
    },
  }
}
