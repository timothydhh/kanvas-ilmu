import { describe, expect, it, vi } from 'vitest'
import { colorFor } from '../../shared/realtime'
import { peopleFrom, supabaseRealtime, type RealtimeClient } from './realtime'

type Handler = (msg: { payload: unknown }) => void

/** A fake Supabase client with one channel that records what it sends. */
function fakeClient() {
  const handlers = new Map<string, Handler | (() => void)>()
  const sent: unknown[] = []
  let presence: Record<string, unknown[]> = {}
  let onStatus: (s: string) => void = () => {}
  const channel = {
    on(type: string, filter: { event: string }, cb: Handler) {
      handlers.set(`${type}:${filter.event}`, cb)
      return channel
    },
    subscribe(cb: (s: string) => void) {
      onStatus = cb
      return channel
    },
    send: vi.fn(async (m: unknown) => void sent.push(m)),
    track: vi.fn(async () => 'ok'),
    presenceState: () => presence,
  }
  const client = {
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
    realtime: { setAuth: vi.fn(async () => {}) },
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(async () => 'ok'),
  } as unknown as RealtimeClient & { channel: ReturnType<typeof vi.fn>; removeChannel: ReturnType<typeof vi.fn>; realtime: { setAuth: ReturnType<typeof vi.fn> } }
  return {
    client,
    channel,
    sent,
    emit: (key: string, payload?: unknown) => (handlers.get(key) as Handler)({ payload }),
    status: (s: string) => onStatus(s),
    setPresence: (p: Record<string, unknown[]>) => (presence = p),
  }
}

const settle = () => new Promise((r) => setTimeout(r, 0))
const me = { userId: 'me', displayName: 'Me' }

describe('supabaseRealtime (K6)', () => {
  it('joins the private board channel with the user token, then goes live and tracks presence', async () => {
    const f = fakeClient()
    const statuses: string[] = []
    supabaseRealtime(f.client).joinBoard('b1', me, { onStatus: (s) => statuses.push(s) })
    await settle()
    expect(f.client.realtime.setAuth).toHaveBeenCalledWith('tok')
    expect(f.client.channel).toHaveBeenCalledWith('board:b1', { config: { private: true, broadcast: { self: false }, presence: { key: 'me' } } })
    f.status('SUBSCRIBED')
    expect(f.channel.track).toHaveBeenCalledWith({ userId: 'me', displayName: 'Me', color: colorFor('me') })
    f.status('CHANNEL_ERROR')
    expect(statuses).toEqual(['connecting', 'live', 'offline'])
  })

  it('passes on well-formed ops and teammates\' cursors only', async () => {
    const f = fakeClient()
    const onOps = vi.fn()
    const onCursor = vi.fn()
    supabaseRealtime(f.client).joinBoard('b1', me, { onOps, onCursor })
    await settle()
    f.emit('broadcast:ops', { version: 2, batch: { batchId: 'x', ops: [] } })
    f.emit('broadcast:ops', { nope: true })
    f.emit('broadcast:cursor', { userId: 'ana', pos: { x: 1, y: 2 } })
    f.emit('broadcast:cursor', { userId: 'me', pos: { x: 1, y: 2 } })
    expect(onOps).toHaveBeenCalledTimes(1)
    expect(onCursor.mock.calls).toEqual([[{ userId: 'ana', pos: { x: 1, y: 2 } }]]) // ana only
  })

  it('throttles cursors but always sends the last position', async () => {
    vi.useFakeTimers()
    try {
      const f = fakeClient()
      let t = 1000
      const ch = supabaseRealtime(f.client, () => t).joinBoard('b1', me, {})
      await vi.advanceTimersByTimeAsync(0)
      ch.sendCursor({ x: 1, y: 1 })
      ch.sendCursor({ x: 2, y: 2 })
      ch.sendCursor({ x: 3, y: 3 })
      expect(f.sent).toHaveLength(1)
      t += 50
      await vi.advanceTimersByTimeAsync(50)
      expect(f.sent).toHaveLength(2)
      expect(f.sent[1]).toEqual({ type: 'broadcast', event: 'cursor', payload: { userId: 'me', pos: { x: 3, y: 3 } } })
      ch.leave()
      ch.leave()
      expect(f.client.removeChannel).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lists each person once, sorted, with their colour', () => {
    const people = peopleFrom({
      a: [{ userId: 'u2', displayName: 'Rina' }, { userId: 'u2', displayName: 'Rina' }],
      b: [{ userId: 'u1', displayName: 'Ana', avatarUrl: 'https://x/a.png' }],
      c: [{ junk: true }],
    })
    expect(people).toEqual([
      { userId: 'u1', displayName: 'Ana', nickname: undefined, avatarUrl: 'https://x/a.png', color: colorFor('u1') },
      { userId: 'u2', displayName: 'Rina', nickname: undefined, avatarUrl: undefined, color: colorFor('u2') },
    ])
  })
})
