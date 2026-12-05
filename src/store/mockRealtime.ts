/**
 * Mock of the live board channel (K6 `RealtimeApi`), for the demo / offline
 * path where `api.realtime` is absent (the mock API provides none).
 *
 * It implements the SAME `RealtimeApi` the real Supabase client implements
 * (`src/shared/realtime.ts`), so `useLiveBoard` treats both the same: swapping
 * the real client in changes nothing in the wiring.
 *
 * Two layers:
 * - In-memory members in THIS tab (used by unit tests and same-tab instances).
 * - An optional `BroadcastChannel` so ops, cursors and presence cross TABS and
 *   WINDOWS of the same browser. With the mock board shared in localStorage,
 *   this gives a real two-browser-tab collaboration demo with no backend.
 */
import type { BoardChannel, BoardChannelHandlers, CursorUpdate, PresenceInfo, PresenceSelf, RealtimeApi, RemoteOps } from '../shared/realtime'
import { colorFor } from '../shared/realtime'
import type { Id } from '../shared/types'

interface Member {
  handlers: BoardChannelHandlers
  self: PresenceInfo
}

export interface MockRealtime extends RealtimeApi {
  /** Test/demo helper: broadcast a saved batch to the board's members (this tab + other tabs). */
  broadcastOps(boardId: Id, event: RemoteOps): void
}

/** Messages carried between tabs over BroadcastChannel. */
type TabMessage =
  | { t: 'ops'; boardId: Id; event: RemoteOps }
  | { t: 'cursor'; boardId: Id; update: CursorUpdate }
  | { t: 'presence'; boardId: Id; self: PresenceInfo; gone?: boolean }
  | { t: 'hello'; boardId: Id } // ask peers to re-announce their presence

/**
 * @param crossTab when true (and BroadcastChannel exists), events cross tabs.
 *   Tests pass false (default) for a deterministic in-memory channel.
 */
export function createMockRealtime(crossTab = false): MockRealtime {
  const boards = new Map<Id, Set<Member>>()
  // Presence of members in OTHER tabs, per board, keyed by userId.
  const remotePeople = new Map<Id, Map<Id, PresenceInfo>>()

  const members = (boardId: Id): Set<Member> => {
    let s = boards.get(boardId)
    if (!s) boards.set(boardId, (s = new Set()))
    return s
  }
  const remote = (boardId: Id): Map<Id, PresenceInfo> => {
    let m = remotePeople.get(boardId)
    if (!m) remotePeople.set(boardId, (m = new Map()))
    return m
  }

  /** Everyone on the board: this tab's members plus known members of other tabs. */
  const roster = (boardId: Id): PresenceInfo[] => {
    const byId = new Map<Id, PresenceInfo>()
    for (const p of remote(boardId).values()) byId.set(p.userId, p)
    for (const m of members(boardId)) byId.set(m.self.userId, m.self)
    return [...byId.values()]
  }
  const announce = (boardId: Id) => {
    const people = roster(boardId)
    for (const m of members(boardId)) m.handlers.onPresence?.(people)
  }

  const bc = crossTab && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('knot-mock-realtime') : null
  const post = (msg: TabMessage) => bc?.postMessage(msg)

  if (bc) {
    bc.onmessage = (e: MessageEvent<TabMessage>) => {
      const msg = e.data
      if (msg.t === 'ops') {
        for (const m of members(msg.boardId)) m.handlers.onOps?.(msg.event)
      } else if (msg.t === 'cursor') {
        for (const m of members(msg.boardId)) m.handlers.onCursor?.(msg.update)
      } else if (msg.t === 'presence') {
        const r = remote(msg.boardId)
        if (msg.gone) r.delete(msg.self.userId)
        else r.set(msg.self.userId, msg.self)
        announce(msg.boardId)
      } else if (msg.t === 'hello') {
        // A new tab joined: re-announce our members so it learns about us.
        for (const m of members(msg.boardId)) post({ t: 'presence', boardId: msg.boardId, self: m.self })
      }
    }
  }

  return {
    joinBoard(boardId: Id, me: PresenceSelf, handlers: BoardChannelHandlers): BoardChannel {
      const self: PresenceInfo = { ...me, color: colorFor(me.userId) }
      const entry: Member = { handlers, self }
      members(boardId).add(entry)
      handlers.onStatus?.('live')
      // Tell other tabs we're here, and ask them to tell us who they are.
      post({ t: 'presence', boardId, self })
      post({ t: 'hello', boardId })
      announce(boardId)
      return {
        sendCursor(pos) {
          const update: CursorUpdate = { userId: me.userId, pos }
          for (const m of members(boardId)) if (m !== entry) m.handlers.onCursor?.(update)
          post({ t: 'cursor', boardId, update })
        },
        leave() {
          if (members(boardId).delete(entry)) {
            post({ t: 'presence', boardId, self, gone: true })
            announce(boardId)
          }
        },
      }
    },
    broadcastOps(boardId, event) {
      for (const m of members(boardId)) m.handlers.onOps?.(event)
      post({ t: 'ops', boardId, event })
    },
  }
}
