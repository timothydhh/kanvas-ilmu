/**
 * Background jobs on Postgres (Track B, B1.4). Backs the C-4 `queue` port for Track C (#57):
 *   enqueue({ kind, payload, dedupeKey?, runAt?, maxAttempts? }) → job id
 *   handle(kind, fn)  register a handler at startup
 * Delivery is at-least-once: a handler can run again after a crash or a failure, so handlers
 * must be idempotent (use the dedupe key or check state first).
 */
import type { Sql } from '../db/sql'

export interface EnqueueInput {
  kind: string
  payload?: unknown
  /** At most one queued or running job per (kind, dedupeKey). A duplicate returns the existing id. */
  dedupeKey?: string
  /** Run no earlier than this. Default: now. */
  runAt?: Date
  /** Default 5. */
  maxAttempts?: number
}

export interface Job<P = unknown> {
  id: string
  kind: string
  payload: P
  /** 1 on the first run. */
  attempt: number
}

export type Handler = (job: Job) => Promise<void>

export interface QueueOptions {
  /** Identifies this process in `locked_by`. */
  workerId?: string
  /** A running job whose worker went quiet for this long is assumed crashed and retried. */
  leaseMs?: number
  /** Delay before retry n (1-based). Default: 2^n seconds, capped at 10 minutes. */
  backoffMs?: (attempt: number) => number
  now?: () => Date
}

export interface Queue {
  enqueue(input: EnqueueInput): Promise<string>
  handle(kind: string, fn: Handler): void
  /** Claim and run at most one ready job. Returns whether a job ran. */
  runOnce(): Promise<boolean>
  /** Poll every `intervalMs` until `stop()`. */
  start(intervalMs?: number): void
  stop(): Promise<void>
}

const defaultBackoff = (attempt: number) => Math.min(10 * 60_000, 1000 * 2 ** attempt)

export function createQueue(sql: Sql, opts: QueueOptions = {}): Queue {
  const workerId = opts.workerId ?? `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const leaseMs = opts.leaseMs ?? 5 * 60_000
  const backoff = opts.backoffMs ?? defaultBackoff
  const now = opts.now ?? (() => new Date())
  const handlers = new Map<string, Handler>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<unknown> = Promise.resolve()
  let stopped = true

  async function enqueue(input: EnqueueInput): Promise<string> {
    if (!input.kind) throw new Error('job kind is required')
    const params = [input.kind, JSON.stringify(input.payload ?? {}), input.dedupeKey ?? null, (input.runAt ?? now()).toISOString(), input.maxAttempts ?? 5]
    const inserted = await sql.query<{ id: string }>(
      `insert into queue_jobs (kind, payload, dedupe_key, run_at, max_attempts)
       values ($1, $2::jsonb, $3, $4::timestamptz, $5)
       on conflict (kind, dedupe_key) where dedupe_key is not null and status in ('queued', 'running') do nothing
       returning id`,
      params,
    )
    if (inserted.rows[0]) return inserted.rows[0].id
    const existing = await sql.query<{ id: string }>(
      `select id from queue_jobs where kind = $1 and dedupe_key = $2 and status in ('queued', 'running') limit 1`,
      [input.kind, input.dedupeKey],
    )
    return existing.rows[0].id
  }

  async function runOnce(): Promise<boolean> {
    const kinds = [...handlers.keys()]
    if (!kinds.length) return false
    const t = now().toISOString()
    // Crashed workers: give their jobs back.
    await sql.query(
      `update queue_jobs set status = 'queued', locked_at = null, locked_by = null
       where status = 'running' and locked_at < $1::timestamptz - make_interval(secs => $2)`,
      [t, leaseMs / 1000],
    )
    const claimed = await sql.query<{ id: string; kind: string; payload: unknown; attempts: number; max_attempts: number }>(
      `update queue_jobs set status = 'running', attempts = attempts + 1, locked_at = $1::timestamptz, locked_by = $2
       where id = (select id from queue_jobs
                    where status = 'queued' and run_at <= $1::timestamptz and kind = any($3::text[])
                    order by run_at, created_at
                    for update skip locked
                    limit 1)
       returning id, kind, payload, attempts, max_attempts`,
      [t, workerId, kinds],
    )
    const row = claimed.rows[0]
    if (!row) return false
    try {
      await handlers.get(row.kind)!({ id: row.id, kind: row.kind, payload: row.payload, attempt: row.attempts })
      await sql.query(`update queue_jobs set status = 'done', finished_at = $2::timestamptz, locked_at = null, locked_by = null where id = $1`, [row.id, now().toISOString()])
    } catch (e) {
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 2000)
      if (row.attempts >= row.max_attempts) {
        await sql.query(
          `update queue_jobs set status = 'failed', last_error = $2, finished_at = $3::timestamptz, locked_at = null, locked_by = null where id = $1`,
          [row.id, message, now().toISOString()],
        )
      } else {
        const retryAt = new Date(now().getTime() + backoff(row.attempts)).toISOString()
        await sql.query(
          `update queue_jobs set status = 'queued', last_error = $2, run_at = $3::timestamptz, locked_at = null, locked_by = null where id = $1`,
          [row.id, message, retryAt],
        )
      }
    }
    return true
  }

  return {
    enqueue,
    handle(kind, fn) {
      if (handlers.has(kind)) throw new Error(`a handler for "${kind}" is already registered`)
      handlers.set(kind, fn)
    },
    runOnce,
    start(intervalMs = 1000) {
      if (!stopped) return
      stopped = false
      const tick = async () => {
        if (stopped) return
        try {
          // Drain what's ready, then wait.
          while (!stopped && (await (running = runOnce()))) {
            /* keep going */
          }
        } catch (e) {
          console.error('[queue]', e)
        }
        if (!stopped) timer = setTimeout(tick, intervalMs)
      }
      timer = setTimeout(tick, 0)
    },
    async stop() {
      stopped = true
      clearTimeout(timer)
      await running.catch(() => {})
    },
  }
}
