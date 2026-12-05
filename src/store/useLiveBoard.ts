/**
 * useLiveBoard (U25-A + U20-A): wire a BoardStore to the live channel (K6).
 *
 * - Every `ops` event becomes `store.applyRemote(batch, version)` (U25-A):
 *   advances the confirmed snapshot WITHOUT undo history, refetches on a gap.
 * - Presence and cursor events are surfaced as React state for the online list
 *   and the cursor layer (U20-A).
 * - Returns `sendCursor` so the canvas can broadcast my own pointer.
 *
 * Takes the real `RealtimeApi` (`api.realtime`) or the in-memory mock — same
 * interface, so nothing here changes when the real Supabase client is used.
 */
import { useEffect, useRef, useState } from 'react'
import type { BoardChannel, PresenceInfo, PresenceSelf, RealtimeApi } from '../shared/realtime'
import type { BoardStore } from './boardStore'

export interface LiveBoardState {
  presence: PresenceInfo[]
  /** Latest cursor position per userId; undefined = no cursor / left. */
  cursors: Record<string, { x: number; y: number } | undefined>
  /** Broadcast my own pointer (board coordinates); null when it leaves. */
  sendCursor: (pos: { x: number; y: number } | null) => void
}

export function useLiveBoard(store: BoardStore | null, realtime: RealtimeApi | undefined, me: PresenceSelf): LiveBoardState {
  const [presence, setPresence] = useState<PresenceInfo[]>([])
  const [cursors, setCursors] = useState<Record<string, { x: number; y: number } | undefined>>({})
  const channelRef = useRef<BoardChannel | null>(null)

  useEffect(() => {
    if (!store || !realtime) return
    const channel = realtime.joinBoard(store.boardId, me, {
      onOps: ({ batch, version }) => store.applyRemote(batch, version),
      onPresence: (people) => setPresence(people),
      onCursor: ({ userId, pos }) => setCursors((prev) => ({ ...prev, [userId]: pos ?? undefined })),
    })
    channelRef.current = channel
    return () => {
      channel.leave()
      channelRef.current = null
      setPresence([])
      setCursors({})
    }
    // me is identity-stable per board session; re-join only on store/realtime change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, realtime])

  return {
    presence,
    cursors,
    sendCursor: (pos) => channelRef.current?.sendCursor(pos),
  }
}
