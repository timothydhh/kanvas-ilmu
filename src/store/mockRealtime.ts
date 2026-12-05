/**
 * In-memory mock of the live board channel (K6 `RealtimeApi`), for the demo /
 * offline path where `api.realtime` is absent (the mock API provides none).
 *
 * It implements the SAME `RealtimeApi` the real Supabase client implements
 * (`src/shared/realtime.ts`), so `useLiveBoard` treats both the same: swapping
 * the real client in changes nothing in the wiring. Broadcasts are in-memory
 * and tab-local — a save in one tab reaches the other tabs of this browser.
 */
import type { BoardChannel, BoardChannelHandlers, CursorUpdate, PresenceInfo, PresenceSelf, RealtimeApi, RemoteOps } from '../shared/realtime'
import { colorFor } from '../shared/realtime'
import type { Id } from '../shared/types'

interface Member {
  handlers: BoardChannelHandlers
  self: PresenceInfo
}

export function createMockRealtime(): RealtimeApi & {
  /** Test/demo helper: broadcast a saved batch to the board's members. */
  broadcastOps(boardId: Id, event: RemoteOps): void
} {
  const boards = new Map<Id, Set<Member>>()

  const members = (boardId: Id): Set<Member> => {
    let s = boards.get(boardId)
    if (!s) boards.set(boardId, (s = new Set()))
    return s
  }

  const presenceList = (boardId: Id): PresenceInfo[] => [...members(boardId)].map((m) => m.self)

  const announce = (boardId: Id) => {
    const people = presenceList(boardId)
    for (const m of members(boardId)) m.handlers.onPresence?.(people)
  }

  return {
    joinBoard(boardId: Id, me: PresenceSelf, handlers: BoardChannelHandlers): BoardChannel {
      const self: PresenceInfo = { ...me, color: colorFor(me.userId) }
      const entry: Member = { handlers, self }
      members(boardId).add(entry)
      handlers.onStatus?.('live')
      announce(boardId) // everyone (including me) gets the updated roster
      return {
        sendCursor(pos) {
          const update: CursorUpdate = { userId: me.userId, pos }
          for (const m of members(boardId)) if (m !== entry) m.handlers.onCursor?.(update)
        },
        leave() {
          if (members(boardId).delete(entry)) announce(boardId)
        },
      }
    },
    broadcastOps(boardId, event) {
      for (const m of members(boardId)) m.handlers.onOps?.(event)
    },
  }
}
