import pg from 'pg'

/**
 * The one thing the server needs from a database: parameterized queries.
 * `pg.Pool` (production) and PGlite (tests) both fit this shape.
 */
export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>
}

/** Postgres error fields we act on (`pg` and PGlite both expose them). */
export interface DbError {
  code?: string
  message: string
}

export const isDbError = (e: unknown): e is DbError =>
  typeof e === 'object' && e !== null && typeof (e as { message?: unknown }).message === 'string'

/**
 * Pool for the Supabase Postgres connection string (Project Settings → Database).
 * The server connects as the database owner, which bypasses row-level security, so every
 * route checks the caller's role itself (see boards/pgRepo.ts). RLS stays as the second
 * line of defence for anything a browser could reach directly.
 */
export function createPgSql(connectionString: string): Sql & { end(): Promise<void> } {
  const pool = new pg.Pool({ connectionString, max: 10 })
  return {
    query: async <T>(text: string, params?: unknown[]) => {
      const res = await pool.query(text, params)
      return { rows: res.rows as T[] }
    },
    end: () => pool.end(),
  }
}
