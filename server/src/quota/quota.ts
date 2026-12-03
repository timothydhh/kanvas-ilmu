import type { MiddlewareHandler } from 'hono'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'

/**
 * Per-user AI quota (B1.6, PRD §8.5): a monthly allowance on the platform's key. A user with their
 * own provider key (BYOK) is limited only by that key, so they skip the check.
 *
 * The limits are a product decision (PRD §14 Q2) and come from config; with none set, the
 * hook lets everything through. Jobs that call no model (Markdown import) don't count.
 * Months are calendar months in UTC.
 */
export interface QuotaLimits {
  /** Model jobs per user per month. */
  monthlyJobs?: number
  /** Recorded model cost (ai_jobs.cost_usd) per user per month. */
  monthlyCostUsd?: number
}

export interface QuotaUsage {
  jobs: number
  costUsd: number
}

export async function monthlyUsage(sql: Sql, userId: string, now = new Date()): Promise<QuotaUsage> {
  const { rows } = await sql.query<{ jobs: number; cost: string | null }>(
    `select count(*)::int as jobs, sum(cost_usd)::text as cost from ai_jobs
      where user_id = $1 and kind <> 'import_markdown'
        and created_at >= date_trunc('month', $2::timestamptz at time zone 'utc') at time zone 'utc'`,
    [userId, now.toISOString()],
  )
  return { jobs: rows[0]?.jobs ?? 0, costUsd: Number(rows[0]?.cost ?? 0) }
}

/** Throws `quota_exceeded` (429, not retryable) when the caller is over a limit. */
export async function checkQuota(sql: Sql, userId: string, limits: QuotaLimits, now = new Date()): Promise<void> {
  if (limits.monthlyJobs === undefined && limits.monthlyCostUsd === undefined) return
  const byok = await sql.query(`select 1 from provider_connections where user_id = $1 limit 1`, [userId])
  if (byok.rows[0]) return
  const used = await monthlyUsage(sql, userId, now)
  const overJobs = limits.monthlyJobs !== undefined && used.jobs >= limits.monthlyJobs
  const overCost = limits.monthlyCostUsd !== undefined && used.costUsd >= limits.monthlyCostUsd
  if (overJobs || overCost) {
    throw new HttpError('quota_exceeded', "you've used this month's free AI allowance; add your own API key in settings to keep going", undefined, undefined, false)
  }
}

/** Hono middleware for `/ai/*`, after auth. Only requests that start a job count against the quota. */
export function quotaMiddleware(sql: Sql, limits: QuotaLimits, now: () => Date = () => new Date()): MiddlewareHandler<{ Variables: { user: { id: string } } }> {
  return async (c, next) => {
    if (c.req.method === 'POST') {
      // Markdown import calls no model, so it stays available over the allowance.
      // Hono caches the parsed body, so the route reads the same one.
      const kind = await c.req.json().then((b: { kind?: unknown }) => b?.kind, () => undefined)
      if (kind !== 'import_markdown') await checkQuota(sql, c.get('user').id, limits, now())
    }
    await next()
  }
}
