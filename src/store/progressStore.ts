/**
 * Private mastery per node. Not board content (AGENTS.md §4), so it isn't an
 * op, isn't in undo history, and is saved with api.boards.setProgress.
 */
import type { MasteryStatus } from '../shared/types'
import type { BoardApi } from './boardStore'

export interface ProgressStore {
  get(): Readonly<Record<string, MasteryStatus>>
  subscribe(listener: () => void): () => void
  set(nodeId: string, status: MasteryStatus): void
}

export function createProgressStore(
  api: BoardApi,
  boardId: string,
  initial: Record<string, MasteryStatus>,
  onError: (message: string) => void = () => {},
): ProgressStore {
  let state: Record<string, MasteryStatus> = { ...initial }
  const listeners = new Set<() => void>()
  const emit = () => listeners.forEach((l) => l())
  return {
    get: () => state,
    subscribe(l) {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    set(nodeId, status) {
      if (state[nodeId] === status) return
      const prev = state[nodeId]
      state = { ...state, [nodeId]: status }
      emit()
      api.boards.setProgress(boardId, nodeId, status).catch(() => {
        // Roll back only if nothing changed it since.
        if (state[nodeId] === status) {
          const next = { ...state }
          if (prev === undefined) delete next[nodeId]
          else next[nodeId] = prev
          state = next
          emit()
        }
        onError("Couldn't save your progress")
      })
    },
  }
}
