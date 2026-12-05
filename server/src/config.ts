import { z } from 'zod'

/** `FOO=` in a .env file means unset, not 0. */
const emptyIsUnset = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v)

/** Server configuration, read once from the environment and validated. */
const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  /** Comma-separated list of browser origins allowed to call the API. */
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173')
    .transform((s) =>
      s
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ),
  /** Maximum request body. Op batches are the largest payloads. */
  MAX_BODY_BYTES: z.coerce.number().int().positive().default(5 * 1024 * 1024),
  /** The web app's origin, for links the server builds (invites). */
  APP_ORIGIN: z.url().default('http://localhost:5173'),
  /** Largest file upload. */
  MAX_FILE_BYTES: z.coerce.number().int().positive().default(50 * 1024 * 1024),
  /** Supabase service role key: bypasses RLS, used only for Storage here. Server only. */
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20).optional(),
  /**
   * Encrypts users' own provider keys (BYOK) at rest: 32 bytes, base64 (`openssl rand -base64 32`).
   * Server only. Without it, BYOK is off and the platform key is used.
   */
  PROVIDER_KEY_SECRET: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded')
    .optional(),
  /**
   * Free AI allowance per user per calendar month (UTC), on the platform's key. Unset = no limit.
   * The numbers are a product decision (PRD §14 Q2). Users with their own key skip it.
   */
  AI_QUOTA_MONTHLY_JOBS: z.preprocess(emptyIsUnset, z.coerce.number().int().nonnegative().optional()),
  AI_QUOTA_MONTHLY_COST_USD: z.preprocess(emptyIsUnset, z.coerce.number().nonnegative().optional()),
  /**
   * Demo trial: accounts created after this ISO time get only AI_TRIAL_JOBS AI runs in total (not per month).
   * Accounts that existed before it keep the normal allowance. Unset = no trial limit.
   */
  AI_TRIAL_USERS_SINCE: z.preprocess(emptyIsUnset, z.string().datetime({ offset: true }).optional()),
  AI_TRIAL_JOBS: z.preprocess(emptyIsUnset, z.coerce.number().int().nonnegative().default(1)),
  /** Private Storage bucket for uploads. */
  STORAGE_BUCKET: z.string().min(3).default('files'),
  /** Reported by /health. Set by the deploy pipeline. */
  GIT_SHA: z.string().default('dev'),
  /** Supabase project URL, e.g. https://abcd.supabase.co. Required in production. */
  SUPABASE_URL: z.url().optional(),
  /** Postgres connection string (Supabase: Project Settings → Database). Without it, board routes answer 503. */
  DATABASE_URL: z.string().startsWith('postgres').optional(),
  /** Only for legacy projects that sign tokens with a shared HS256 secret. New projects use signing keys (JWKS). */
  SUPABASE_JWT_SECRET: z.string().min(32).optional(),
}).refine((c) => c.NODE_ENV !== 'production' || c.SUPABASE_URL, {
  path: ['SUPABASE_URL'],
  message: 'is required in production',
})

export type Config = z.infer<typeof ConfigSchema>

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = ConfigSchema.safeParse(env)
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')
    throw new Error(`Invalid server configuration:\n${problems}`)
  }
  return parsed.data
}
