import { beforeEach, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../db/testDb'
import { createQueue, type Job } from './queue'

/** The job queue on PGlite with the real migration. Time is controlled with a fake clock. */

let t: TestDb
let clock: Date
const now = () => clock
const advance = (ms: number) => (clock = new Date(clock.getTime() + ms))
const status = async (id: string) =>
  (await t.sql.query<{ status: string; attempts: number; last_error: string | null }>(`select status, attempts, last_error from queue_jobs where id = $1`, [id])).rows[0]

beforeEach(async () => {
  t = await createTestDb()
  clock = new Date('2026-12-03T10:00:00Z')
})

describe('job queue', () => {
  it('runs a job once with its payload and marks it done', async () => {
    const q = createQueue(t.sql, { now })
    const seen: Job[] = []
    q.handle('extract', async (job) => void seen.push(job))
    const id = await q.enqueue({ kind: 'extract', payload: { fileId: 'f1' } })
    expect(await q.runOnce()).toBe(true)
    expect(await q.runOnce()).toBe(false)
    expect(seen).toMatchObject([{ id, kind: 'extract', payload: { fileId: 'f1' }, attempt: 1 }])
    expect(seen[0].signal.aborted).toBe(false)
    expect(await status(id)).toMatchObject({ status: 'done', attempts: 1 })
  })

  it('dedupes queued or running jobs by (kind, dedupeKey), but not finished ones', async () => {
    const q = createQueue(t.sql, { now })
    q.handle('extract', async () => {})
    const a = await q.enqueue({ kind: 'extract', dedupeKey: 'file:f1' })
    expect(await q.enqueue({ kind: 'extract', dedupeKey: 'file:f1' })).toBe(a)
    expect(await q.enqueue({ kind: 'summary', dedupeKey: 'file:f1' })).not.toBe(a)
    await q.runOnce()
    expect(await q.enqueue({ kind: 'extract', dedupeKey: 'file:f1' })).not.toBe(a)
  })

  it('retries with backoff, then succeeds', async () => {
    const q = createQueue(t.sql, { now, backoffMs: (n) => n * 1000 })
    let calls = 0
    q.handle('flaky', async () => {
      if (++calls < 3) throw new Error(`boom ${calls}`)
    })
    const id = await q.enqueue({ kind: 'flaky' })
    expect(await q.runOnce()).toBe(true)
    expect(await status(id)).toMatchObject({ status: 'queued', attempts: 1, last_error: 'boom 1' })
    expect(await q.runOnce()).toBe(false) // not due yet
    advance(1000)
    await q.runOnce()
    advance(2000)
    await q.runOnce()
    expect(await status(id)).toMatchObject({ status: 'done', attempts: 3 })
  })

  it('gives up after maxAttempts', async () => {
    const q = createQueue(t.sql, { now, backoffMs: () => 0 })
    q.handle('broken', async () => {
      throw new Error('always')
    })
    const id = await q.enqueue({ kind: 'broken', maxAttempts: 2 })
    await q.runOnce()
    await q.runOnce()
    expect(await q.runOnce()).toBe(false)
    expect(await status(id)).toMatchObject({ status: 'failed', attempts: 2, last_error: 'always' })
  })

  it('gives a crashed worker\'s job to another worker after the lease', async () => {
    const crashed = createQueue(t.sql, { now, leaseMs: 60_000, workerId: 'a' })
    crashed.handle('extract', () => new Promise<void>(() => {})) // never finishes
    const id = await crashed.enqueue({ kind: 'extract' })
    void crashed.runOnce()
    await new Promise((r) => setTimeout(r, 20))
    expect(await status(id)).toMatchObject({ status: 'running' })

    const healthy = createQueue(t.sql, { now, leaseMs: 60_000, workerId: 'b' })
    const runs: number[] = []
    healthy.handle('extract', async (job) => void runs.push(job.attempt))
    expect(await healthy.runOnce()).toBe(false) // lease still valid
    advance(61_000)
    expect(await healthy.runOnce()).toBe(true)
    expect(runs).toEqual([2])
    expect(await status(id)).toMatchObject({ status: 'done' })
  })

  it('fails a job that keeps killing its worker once it has used every attempt (review on #62)', async () => {
    const id = await createQueue(t.sql, { now }).enqueue({ kind: 'oom', maxAttempts: 2 })
    for (const w of ['a', 'b', 'c', 'd']) {
      const q = createQueue(t.sql, { now, leaseMs: 1000, heartbeatMs: 1e9, workerId: w })
      q.handle('oom', () => new Promise<void>(() => {})) // the process "dies": never returns
      void q.runOnce()
      await new Promise((r) => setTimeout(r, 20))
      advance(2000)
    }
    await createQueue(t.sql, { now, leaseMs: 1000 }).runOnce() // reclaim pass
    expect(await status(id)).toMatchObject({ status: 'failed', attempts: 2, last_error: expect.stringMatching(/lease expired/) })
  })

  it('a worker that lost its lease cannot overwrite the new owner\'s state, and its signal is aborted (review on #62)', async () => {
    let releaseSlow!: () => void
    let slowSignal!: AbortSignal
    const slow = createQueue(t.sql, { now, leaseMs: 1000, heartbeatMs: 10, workerId: 'slow' })
    slow.handle('render', (job) => {
      slowSignal = job.signal
      return new Promise<void>((r) => (releaseSlow = r))
    })
    const id = await slow.enqueue({ kind: 'render', dedupeKey: 'thumb:p1' })
    const slowRun = slow.runOnce()
    await new Promise((r) => setTimeout(r, 20))

    // The lease runs out (heartbeats use the fake clock, so stop them from renewing by jumping ahead).
    advance(5000)
    let releaseFast!: () => void
    const fast = createQueue(t.sql, { now, leaseMs: 1000, heartbeatMs: 1e9, workerId: 'fast' })
    fast.handle('render', () => new Promise<void>((r) => (releaseFast = r)))
    const fastRun = fast.runOnce()
    await new Promise((r) => setTimeout(r, 50))
    expect(await status(id)).toMatchObject({ status: 'running', attempts: 2 })
    expect(slowSignal.aborted).toBe(true) // its heartbeat found the job gone

    releaseSlow()
    await slowRun
    expect(await status(id)).toMatchObject({ status: 'running', attempts: 2 }) // untouched
    expect(await slow.enqueue({ kind: 'render', dedupeKey: 'thumb:p1' })).toBe(id) // dedupe slot still held
    releaseFast()
    await fastRun
    expect(await status(id)).toMatchObject({ status: 'done', attempts: 2 })
  })

  it('stop(graceMs) aborts a handler that does not finish in time', async () => {
    const q = createQueue(t.sql, { now })
    let signal!: AbortSignal
    q.handle('hang', (job) => {
      signal = job.signal
      return new Promise<void>((_, reject) => job.signal.addEventListener('abort', () => reject(new Error('aborted'))))
    })
    await q.enqueue({ kind: 'hang' })
    q.start(10)
    await new Promise((r) => setTimeout(r, 50))
    await q.stop(20)
    expect(signal.aborted).toBe(true)
  })

  it('only claims kinds it handles, and respects runAt', async () => {
    const q = createQueue(t.sql, { now })
    q.handle('mine', async () => {})
    const other = await q.enqueue({ kind: 'theirs' })
    const later = await q.enqueue({ kind: 'mine', runAt: new Date(clock.getTime() + 5000) })
    expect(await q.runOnce()).toBe(false)
    advance(5000)
    expect(await q.runOnce()).toBe(true)
    expect((await status(other)).status).toBe('queued')
    expect((await status(later)).status).toBe('done')
    expect(() => q.handle('mine', async () => {})).toThrow(/already registered/)
  })

  it('start() drains ready jobs and stop() waits for the current one', async () => {
    const q = createQueue(t.sql, { now })
    const done: number[] = []
    q.handle('n', async (job) => void done.push((job.payload as { n: number }).n))
    for (const n of [1, 2, 3]) await q.enqueue({ kind: 'n', payload: { n } })
    q.start(10)
    await new Promise((r) => setTimeout(r, 100))
    await q.stop()
    expect(done.sort()).toEqual([1, 2, 3])
  })

  it('is closed to clients', async () => {
    await t.db.exec(`set role authenticated;`)
    await expect(t.db.query(`select * from queue_jobs`)).rejects.toThrow(/permission denied/)
    await t.db.exec(`reset role;`)
  })
})
