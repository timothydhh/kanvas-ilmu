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
  /**
   * Aborted when this worker lost the job (its lease expired and another worker may have it) or
   * when `stop()` gives up waiting. Long handlers should pass it on to fetches and check it.
   */
  signal: AbortSignal
}

export type Handler = (job: Job) => Promise<void>

export interface QueueOptions {
  /** Identifies this process in `locked_by`. */
  workerId?: string
  /** A running job whose worker went quiet for this long is assumed crashed and retried. */
  leaseMs?: number
  /** How often a running job renews its lease. Default: leaseMs / 3. */
  heartbeatMs?: number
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
  stop(graceMs?: number): Promise<void>
}

const defaultBackoff = (attempt: number) => Math.min(10 * 60_000, 1000 * 2 ** attempt)

export function createQueue(sql: Sql, opts: QueueOptions = {}): Queue {
  const workerId = opts.workerId ?? `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const leaseMs = opts.leaseMs ?? 5 * 60_000
  const heartbeatMs = opts.heartbeatMs ?? Math.max(1, Math.floor(leaseMs / 3))
  const backoff = opts.backoffMs ?? defaultBackoff
  const now = opts.now ?? (() => new Date())
  const handlers = new Map<string, Handler>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<unknown> = Promise.resolve()
  let stopped = true
  let current: AbortController | undefined

  async function enqueue(input: EnqueueInput): Promise<string> {
    if (!input.kind) throw new Error('job kind is required')
    const params = [input.kind, JSON.stringify(input.payload ?? {}), input.dedupeKey ?? null, (input.runAt ?? now()).toISOString(), input.maxAttempts ?? 5]
    const insert = () =>
      sql.query<{ id: string }>(
        `insert into queue_jobs (kind, payload, dedupe_key, run_at, max_attempts)
         values ($1, $2::jsonb, $3, $4::timestamptz, $5)
         on conflict (kind, dedupe_key) where dedupe_key is not null and status in ('queued', 'running') do nothing
         returning id`,
        params,
      )
    const first = await insert()
    // The insert and the lookup are separate statements, so the duplicate can finish in between:
    // then the insert goes through on the next try.
    for (let tries = 0; tries < 5; tries++) {
      const inserted = tries === 0 ? first : await insert()
      if (inserted.rows[0]) return inserted.rows[0].id
      const existing = await sql.query<{ id: string }>(
        `select id from queue_jobs where kind = $1 and dedupe_key = $2 and status in ('queued', 'running') limit 1`,
        [input.kind, input.dedupeKey],
      )
      if (existing.rows[0]) return existing.rows[0].id
    }
    throw new Error(`could not enqueue ${input.kind} job: its dedupe key kept changing state`)
  }

  async function runOnce(): Promise<boolean> {
    const kinds = [...handlers.keys()]
    if (!kinds.length) return false
    const t = now().toISOString()
    // Crashed workers: give their jobs back, or fail them once they've used every attempt
    // (a job that kills its worker never reaches the catch block below).
    await sql.query(
      `update queue_jobs
          set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
              last_error = case when attempts >= max_attempts then 'lease expired: the worker stopped responding' else last_error end,
              finished_at = case when attempts >= max_attempts then $1::timestamptz else null end,
              locked_at = null, locked_by = null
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

    // Every write below is fenced on (still running, our lock, this attempt): if the lease expired
    // and another worker took the job, nothing here touches its state.
    const FENCE = `id = $1 and status = 'running' and locked_by = $2 and attempts = $3`
    const fence = [row.id, workerId, row.attempts]
    const controller = new AbortController()
    current = controller
    const heartbeat = setInterval(() => {
      sql
        .query(`update queue_jobs set locked_at = $4::timestamptz where ${FENCE} returning id`, [...fence, now().toISOString()])
        .then((r) => {
          if (!r.rows.length) controller.abort(new Error('lease lost'))
        })
        .catch(() => {})
    }, heartbeatMs)
    try {
      await handlers.get(row.kind)!({ id: row.id, kind: row.kind, payload: row.payload, attempt: row.attempts, signal: controller.signal })
      clearInterval(heartbeat)
      await sql.query(`update queue_jobs set status = 'done', finished_at = $4::timestamptz, locked_at = null, locked_by = null where ${FENCE}`, [...fence, now().toISOString()])
    } catch (e) {
      clearInterval(heartbeat)
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 2000)
      if (row.attempts >= row.max_attempts) {
        await sql.query(
          `update queue_jobs set status = 'failed', last_error = $4, finished_at = $5::timestamptz, locked_at = null, locked_by = null where ${FENCE}`,
          [...fence, message, now().toISOString()],
        )
      } else {
        const retryAt = new Date(now().getTime() + backoff(row.attempts)).toISOString()
        await sql.query(
          `update queue_jobs set status = 'queued', last_error = $4, run_at = $5::timestamptz, locked_at = null, locked_by = null where ${FENCE}`,
          [...fence, message, retryAt],
        )
      }
    } finally {
      if (current === controller) current = undefined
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
    /** Waits for the job in flight, up to `graceMs` (default: no limit), then aborts its signal. */
    async stop(graceMs?: number) {
      stopped = true
      clearTimeout(timer)
      const done: Promise<void> = running.then(() => {}, () => {})
      if (graceMs === undefined) return done
      let t: ReturnType<typeof setTimeout> | undefined
      await Promise.race([done, new Promise<void>((r) => (t = setTimeout(r, graceMs)))])
      clearTimeout(t)
      current?.abort(new Error('queue stopped'))
    },
  }
}
