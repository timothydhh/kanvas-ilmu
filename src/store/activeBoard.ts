/**
 * React bindings, plus the save status of the board that's on screen for the
 * app shell's header (A0.3 seam): `useSaveStatus()` works anywhere.
 */
import { useSyncExternalStore } from 'react'
import type { SaveStatus } from '../shared/api'
import type { BoardSnapshot } from '../shared/types'
import type { BoardStore } from './boardStore'
import type { ProgressStore } from './progressStore'

let active: BoardStore | null = null
const activeListeners = new Set<() => void>()

/** Called by BoardView when a board mounts/unmounts. */
export function setActiveBoardStore(store: BoardStore | null) {
  active = store
  activeListeners.forEach((l) => l())
}

function subscribeActiveStatus(cb: () => void) {
  activeListeners.add(cb)
  let unsub = active?.subscribeSaveStatus(cb)
  const onSwap = () => {
    unsub?.()
    unsub = active?.subscribeSaveStatus(cb)
  }
  activeListeners.add(onSwap)
  return () => {
    activeListeners.delete(cb)
    activeListeners.delete(onSwap)
    unsub?.()
  }
}

/** Save status of the board on screen; 'saved' when no board is open. */
export function useSaveStatus(): SaveStatus {
  return useSyncExternalStore(subscribeActiveStatus, () => active?.getSaveStatus() ?? 'saved')
}

export function useBoardSnapshot(store: BoardStore): BoardSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot)
}

export function useProgress(store: ProgressStore) {
  return useSyncExternalStore(store.subscribe, store.get)
}
