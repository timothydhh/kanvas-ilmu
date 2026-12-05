import { boardTopic, type RemoteOps } from '../../../src/shared/realtime'

/** Sends a saved batch to everyone on the board's live channel (U25, PRD-final K6). Never throws. */
export type BoardBroadcaster = (boardId: string, event: RemoteOps) => Promise<void>

export interface BroadcastOptions {
  supabaseUrl: string
  serviceRoleKey: string
  fetch?: typeof fetch
  logError?: (message: string, err: unknown) => void
  /** Give up after this long, so a slow Realtime never holds a request. Default 3 s. */
  timeoutMs?: number
}

/**
 * Supabase Realtime's REST broadcast, with the service role (it bypasses the channel's RLS). Fire and
 * forget: a missed broadcast only means teammates see the change on their next refetch, so failures
 * are logged, not raised.
 */
export function supabaseBroadcaster(options: BroadcastOptions): BoardBroadcaster {
  const url = `${options.supabaseUrl.replace(/\/+$/, '')}/realtime/v1/api/broadcast`
  const fetchImpl = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a))
  const logError = options.logError ?? ((m: string, e: unknown) => console.error(m, e))
  return async (boardId, event) => {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { apikey: options.serviceRoleKey, authorization: `Bearer ${options.serviceRoleKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ messages: [{ topic: boardTopic(boardId), event: 'ops', payload: event, private: true }] }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
      })
      if (!res.ok) logError(`live broadcast for board ${boardId} failed`, new Error(`HTTP ${res.status}`))
    } catch (err) {
      logError(`live broadcast for board ${boardId} failed`, err)
    }
  }
}
