import type { MiddlewareHandler } from 'hono'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'
import { JOB_KINDS, modelRefFor, PROVIDERS, type GatewayConfig } from '../ai/gateway'
import type { AiJobKind } from '../../../src/shared/ai'
import type { KeysPort, Provider } from '../ai/ports'

/**
 * Per-user AI quota (B1.6, PRD §8.5): a monthly allowance on the platform's key. A job that runs on
 * the user's own provider key (BYOK) is limited only by that key, so it skips the check.
 *
 * The limits are a product decision (PRD §14 Q2) and come from config; with none set, the
 * hook lets everything through. Only job starts (`POST /ai/jobs`) are checked, and Markdown
 * import (no model) doesn't count. Months are calendar months in UTC.
 */
export interface QuotaLimits {
  /** Model jobs per user per month. */
  monthlyJobs?: number
  /** Recorded model cost (ai_jobs.cost_usd) per user per month. */
  monthlyCostUsd?: number
  /** Demo trial: accounts created after `since` get `jobs` AI runs in total, ever. */
  trial?: { since: Date; jobs: number }
}

export interface QuotaUsage {
  jobs: number
  costUsd: number
}

/** Counted AI runs since `from` (null = ever), by the same rules as the monthly allowance. */
async function countedJobs(sql: Sql, userId: string, from: string | null): Promise<QuotaUsage> {
  const { rows } = await sql.query<{ jobs: number; cost: string | null }>(
    `select count(*)::int as jobs, sum(cost_usd)::text as cost from ai_jobs
      where user_id = $1 and kind <> 'import_markdown' and not discounted
        and (status not in ('cancelled', 'error') or coalesce(tokens_in, 0) + coalesce(tokens_out, 0) > 0)
        and ($2::timestamptz is null or created_at >= $2::timestamptz)`,
    [userId, from],
  )
  return { jobs: rows[0]?.jobs ?? 0, costUsd: Number(rows[0]?.cost ?? 0) }
}

/** Whether this account is a demo-trial account (created after the trial cut-off). */
async function isTrialUser(sql: Sql, userId: string, since: Date): Promise<boolean> {
  const { rows } = await sql.query<{ trial: boolean }>(
    `select created_at > $2::timestamptz as trial from auth.users where id = $1`,
    [userId, since.toISOString()],
  )
  return rows[0]?.trial === true
}

export async function monthlyUsage(sql: Sql, userId: string, now = new Date()): Promise<QuotaUsage> {
  const { rows } = await sql.query<{ jobs: number; cost: string | null }>(
    `select count(*)::int as jobs, sum(cost_usd)::text as cost from ai_jobs
      where user_id = $1 and kind <> 'import_markdown' and not discounted
        -- A job stopped or failed before the model did any work doesn't count (#203); one that spent tokens does.
        and (status not in ('cancelled', 'error') or coalesce(tokens_in, 0) + coalesce(tokens_out, 0) > 0)
        and created_at >= date_trunc('month', $2::timestamptz at time zone 'utc') at time zone 'utc'`,
    [userId, now.toISOString()],
  )
  return { jobs: rows[0]?.jobs ?? 0, costUsd: Number(rows[0]?.cost ?? 0) }
}

const noLimits = (l: QuotaLimits) => l.monthlyJobs === undefined && l.monthlyCostUsd === undefined && l.trial === undefined

/** Throws `quota_exceeded` (429, not retryable) when the caller is over a limit. */
export async function checkQuota(sql: Sql, userId: string, limits: QuotaLimits, now = new Date()): Promise<void> {
  if (noLimits(limits)) return
  if (limits.trial && (await isTrialUser(sql, userId, limits.trial.since))) {
    const ever = await countedJobs(sql, userId, null)
    if (ever.jobs >= limits.trial.jobs) {
      throw new HttpError('quota_exceeded', "this demo account has used its free AI generation. Thanks for trying KNOT!", undefined, undefined, false)
    }
  }
  const used = await monthlyUsage(sql, userId, now)
  const overJobs = limits.monthlyJobs !== undefined && used.jobs >= limits.monthlyJobs
  const overCost = limits.monthlyCostUsd !== undefined && used.costUsd >= limits.monthlyCostUsd
  if (overJobs || overCost) {
    throw new HttpError('quota_exceeded', "you've used this month's free AI allowance; it resets on the 1st", undefined, undefined, false)
  }
}

/**
 * The provider a job request will run on, by the gateway router's own rule (`modelRefFor` in ai/gateway.ts).
 * It reads the body before the route checks it, so anything malformed is ignored. Null for jobs that call no
 * model, and for a body without a known kind, which the route refuses anyway.
 */
export function jobProvider(config: GatewayConfig, body: unknown): Provider | null {
  const b = (typeof body === 'object' && body !== null ? body : {}) as { kind?: unknown; model?: { provider?: unknown; model?: unknown } }
  if (!JOB_KINDS.includes(b.kind as AiJobKind)) return null
  const { provider, model } = b.model ?? {}
  const picked = PROVIDERS.includes(provider as Provider) && typeof model === 'string' ? { provider: provider as Provider, model } : undefined
  return modelRefFor(config, { kind: b.kind as AiJobKind, model: picked })?.provider ?? null
}

/**
 * The provider a chat-window message (`POST /ai/assistant`, U11) will most likely run on (#204). Its body has
 * no job `kind` (the server picks the job), so this is the model it names, else the server's default model.
 */
export function assistantProvider(config: GatewayConfig, body: unknown): Provider | null {
  const b = (typeof body === 'object' && body !== null ? body : {}) as { model?: { provider?: unknown; model?: unknown } }
  const { provider, model } = b.model ?? {}
  if (PROVIDERS.includes(provider as Provider) && typeof model === 'string') return provider as Provider
  return config.default.provider
}

export interface QuotaOptions {
  sql: Sql
  limits: QuotaLimits
  /** The same port the model router reads, so "has a usable own key" means exactly what the router means. */
  keys: KeysPort
  /** Which provider this job will use; null when it uses no model or no provider key could apply. */
  providerFor: (body: unknown, path: string) => Provider | null
  now?: () => Date
}

/** The quota hook for `/ai/*`, after auth. */
/** Routes that start a model call and so count toward the allowance. */
const METERED = new Set(['/ai/jobs', '/ai/assistant'])

export function quotaMiddleware(opts: QuotaOptions): MiddlewareHandler<{ Variables: { user: { id: string } } }> {
  const now = opts.now ?? (() => new Date())
  return async (c, next) => {
    // Only job starts count. Other routes (e.g. reporting a job's outcome) are never refused here.
    // The chat window (U11) picks and runs a job per message, so it counts like a job start.
    const path = c.req.path.replace(/\/+$/, '')
    if (c.req.method !== 'POST' || !METERED.has(path) || noLimits(opts.limits)) return next()
    // Hono caches the parsed body, so the route reads the same one.
    const body: unknown = await c.req.json().catch(() => undefined)
    // Markdown import calls no model, so it stays available over the allowance.
    if ((body as { kind?: unknown } | undefined)?.kind === 'import_markdown') return next()

    const userId = c.get('user').id
    // A job that will run on the user's own (usable) key costs the platform nothing.
    const provider = opts.providerFor(body, path)
    if (provider && (await opts.keys.providerKey({ id: userId }, provider))) return next()

    await checkQuota(opts.sql, userId, opts.limits, now())
    await next()
  }
}
