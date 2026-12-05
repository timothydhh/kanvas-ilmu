import { describe, expect, it } from 'vitest'
import { supabaseBroadcaster } from './broadcast'

const event = { batch: { batchId: 'b1' } as never, version: 7 }

describe('supabaseBroadcaster (U25)', () => {
  it("posts the batch to the board's private channel with the service role", async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const send = supabaseBroadcaster({
      supabaseUrl: 'https://x.supabase.co/',
      serviceRoleKey: 'service-key-123456789',
      fetch: async (url, init) => (calls.push({ url: String(url), init: init! }), new Response(null, { status: 202 })),
    })
    await send('11111111-1111-1111-1111-111111111111', event)
    expect(calls[0].url).toBe('https://x.supabase.co/realtime/v1/api/broadcast')
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer service-key-123456789')
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      messages: [{ topic: 'board:11111111-1111-1111-1111-111111111111', event: 'ops', payload: event, private: true }],
    })
  })

  it('logs and swallows failures, so a save never fails because of the live channel', async () => {
    const logged: string[] = []
    const logError = (m: string) => void logged.push(m)
    const refused = supabaseBroadcaster({ supabaseUrl: 'https://x.supabase.co', serviceRoleKey: 'k'.repeat(20), logError, fetch: async () => new Response(null, { status: 500 }) })
    const down = supabaseBroadcaster({ supabaseUrl: 'https://x.supabase.co', serviceRoleKey: 'k'.repeat(20), logError, fetch: async () => { throw new TypeError('fetch failed') } })
    await expect(refused('b', event)).resolves.toBeUndefined()
    await expect(down('b', event)).resolves.toBeUndefined()
    expect(logged).toHaveLength(2)
  })
})
