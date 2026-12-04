/**
 * The live channel (U25-B / U20-B, contract K6 in src/shared/realtime.ts) over Supabase Realtime.
 * One private channel per board: the server broadcasts saved batches as `ops`, clients send `cursor`,
 * and presence lists who is on the board. Joining needs project membership (RLS on realtime.messages).
 */
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import {
  boardTopic,
  colorFor,
  CURSOR_MAX_PER_SECOND,
  isCursorUpdate,
  isRemoteOps,
  type BoardChannel,
  type BoardChannelHandlers,
  type PresenceInfo,
  type PresenceSelf,
  type RealtimeApi,
} from '../../shared/realtime'

/** The minimum of the Supabase client this needs, so tests can pass a fake. */
export type RealtimeClient = Pick<SupabaseClient, 'channel' | 'removeChannel' | 'auth'> & {
  realtime: { setAuth(token?: string | null): Promise<void> | void }
}

const isPresence = (v: unknown): v is PresenceInfo =>
  typeof v === 'object' && v !== null && typeof (v as PresenceInfo).userId === 'string' && typeof (v as PresenceInfo).displayName === 'string'

/** Everyone in a presence state, one entry per user (a user with two tabs shows once), sorted by name. */
export function peopleFrom(state: Record<string, unknown[]>): PresenceInfo[] {
  const byUser = new Map<string, PresenceInfo>()
  for (const metas of Object.values(state)) {
    for (const m of metas) {
      if (!isPresence(m) || byUser.has(m.userId)) continue
      const { userId, displayName, nickname, avatarUrl } = m
      byUser.set(userId, { userId, displayName, nickname, avatarUrl, color: colorFor(userId) })
    }
  }
  return [...byUser.values()].sort((a, b) => a.displayName.localeCompare(b.displayName))
}

export function supabaseRealtime(sb: RealtimeClient, now: () => number = () => Date.now()): RealtimeApi {
  return {
    joinBoard(boardId, me: PresenceSelf, h: BoardChannelHandlers): BoardChannel {
      let left = false
      let channel: RealtimeChannel | null = null
      // Cursor throttle: at most CURSOR_MAX_PER_SECOND sends, and the last position always goes out.
      const gap = 1000 / CURSOR_MAX_PER_SECOND
      let lastSent = 0
      let pending: { x: number; y: number } | null | undefined
      let timer: ReturnType<typeof setTimeout> | null = null
      const flush = () => {
        timer = null
        if (left || !channel || pending === undefined) return
        lastSent = now()
        void channel.send({ type: 'broadcast', event: 'cursor', payload: { userId: me.userId, pos: pending } })
        pending = undefined
      }

      h.onStatus?.('connecting')
      void (async () => {
        // Private channels authorize with the user's token; set it before joining.
        const { data } = await sb.auth.getSession()
        if (left) return
        await sb.realtime.setAuth(data.session?.access_token ?? null)
        if (left) return
        const ch = sb.channel(boardTopic(boardId), { config: { private: true, broadcast: { self: false }, presence: { key: me.userId } } })
        channel = ch
        ch.on('broadcast', { event: 'ops' }, ({ payload }) => {
          if (isRemoteOps(payload)) h.onOps?.(payload)
        })
        ch.on('broadcast', { event: 'cursor' }, ({ payload }) => {
          if (isCursorUpdate(payload) && payload.userId !== me.userId) h.onCursor?.(payload)
        })
        ch.on('presence', { event: 'sync' }, () => h.onPresence?.(peopleFrom(ch.presenceState() as Record<string, unknown[]>)))
        ch.subscribe((status) => {
          if (left) return
          if (status === 'SUBSCRIBED') {
            h.onStatus?.('live')
            void ch.track({ ...me, color: colorFor(me.userId) })
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            // supabase-js rejoins by itself; the board should refetch once it's live again.
            h.onStatus?.('offline')
          }
        })
      })().catch(() => {
        if (!left) h.onStatus?.('offline')
      })

      return {
        sendCursor(pos) {
          if (left) return
          pending = pos
          const wait = lastSent + gap - now()
          if (wait <= 0) flush()
          else timer ??= setTimeout(flush, wait)
        },
        leave() {
          if (left) return
          left = true
          if (timer) clearTimeout(timer)
          if (channel) void sb.removeChannel(channel)
        },
      }
    },
  }
}
