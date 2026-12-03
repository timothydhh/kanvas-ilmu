import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { KanvasApi, Session } from '../../../src/shared/api'
import { describeApiContract, type ApiContractHarness, type ContractUser } from '../../../src/shared/api.contract'
import { createApp } from '../app'
import type { VerifyToken } from '../auth'
import { loadConfig } from '../config'
import { createTestDb, type TestDb } from '../db/testDb'
import { HttpError } from '../errors'
import { memoryStorage } from '../files/storage'

/**
 * The C-2 contract suite (B0.8) against the real client (src/api/real/client.ts) talking to the real
 * server in-process: the client's fetch calls `app.fetch`, the database is PGlite with every
 * migration, and Supabase Auth is replaced by a fake adapter whose access token is the user id.
 * The mock runs the same suite in src/api/mockApi.contract.test.ts.
 */

// The real client is browser code: its sign-in adapter imports @supabase/supabase-js and uses DOM
// types. Importing it by a computed path keeps the server's type-check on server code (the root
// type-check covers the client); at run time the client needs neither.
type CreateRealApi = (o: {
  baseUrl: string
  auth: FakeAuth
  fetch: typeof fetch
  xhr: () => unknown
}) => KanvasApi
const clientPath = new URL('../../../src/api/real/client.ts', import.meta.url).href
const { createRealApi } = (await import(/* @vite-ignore */ clientPath)) as { createRealApi: CreateRealApi }

type AuthEvent = 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'USER_UPDATED'
/** Same shape as the client's `AuthAdapter` (src/api/real/auth.ts). */
interface FakeAuth {
  getSession(): Promise<Session | null>
  accessToken(): Promise<string | null>
  signInWithEmail(email: string): Promise<void>
  signInWithGoogle(): Promise<void>
  signOut(): Promise<void>
  onSessionChange(cb: (session: Session | null, event: AuthEvent) => void): () => void
}

const BASE = 'https://api.contract.test'

let db: TestDb | null = null
const known = new Set<string>()
const verifyToken: VerifyToken = async (token) => {
  if (!known.has(token)) throw new HttpError('unauthorized', 'invalid access token')
  return { id: token, email: null, token }
}

/** Uploads go through XHR in the browser (for progress); this one sends the same request through `fetch`. */
function fetchXhr(fetchImpl: typeof fetch) {
  return () => {
    const headers: Record<string, string> = {}
    let method = 'GET'
    let url = ''
    const xhr = {
      status: 0,
      responseText: '',
      upload: { onprogress: null as null | ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) },
      onload: null as null | (() => void),
      onerror: null as null | (() => void),
      open(m: string, u: string) {
        method = m
        url = u
      },
      setRequestHeader(k: string, v: string) {
        headers[k] = v
      },
      send(body: FormData) {
        fetchImpl(url, { method, headers, body }).then(
          async (res) => {
            xhr.status = res.status
            xhr.responseText = await res.text()
            xhr.onload?.()
          },
          () => xhr.onerror?.(),
        )
      },
    }
    return xhr
  }
}

async function realHarness(): Promise<ApiContractHarness> {
  db ??= await createTestDb()
  const t = db
  const app = createApp(loadConfig({ NODE_ENV: 'test', APP_ORIGIN: 'https://app.contract.test' }), { verifyToken, sql: t.sql, storage: memoryStorage() })
  const run = randomUUID().slice(0, 8) // one database for the whole file: keep each case's users apart
  const emailOf = (label: string) => `${label}-${run}@contract.test`
  const users = new Map<string, ContractUser>()

  function client(token: string | null, session: Session | null) {
    let listener: ((s: Session | null, e: AuthEvent) => void) | null = null
    const inFlight: Promise<unknown>[] = []
    const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
      const p = Promise.resolve(app.fetch(new Request(input, init)))
      inFlight.push(p)
      return p
    }) as typeof fetch
    const auth: FakeAuth = {
      getSession: async () => session,
      accessToken: async () => token,
      signInWithEmail: async () => {},
      signInWithGoogle: async () => {},
      signOut: async () => {},
      onSessionChange(cb) {
        listener = cb
        return () => (listener = null)
      },
    }
    const api = createRealApi({ baseUrl: BASE, auth, fetch: fetchImpl, xhr: fetchXhr(fetchImpl) })
    return {
      api,
      /** What Supabase does after a magic link: SIGNED_IN, which makes the client claim email invites. */
      async signIn() {
        const off = api.auth.onSessionChange(() => {})
        listener?.(session, 'SIGNED_IN')
        off()
        await Promise.all(inFlight.splice(0))
        await new Promise((r) => setTimeout(r, 0)) // let the client finish reading the claim response
      },
    }
  }

  return {
    emailOf,
    async user(label) {
      let u = users.get(label)
      if (!u) {
        const id = randomUUID()
        const email = emailOf(label)
        await t.addUser(id, email)
        known.add(id)
        const c = client(id, { user: { id, email, name: label }, expiresAt: new Date(Date.now() + 3600_000).toISOString() })
        await c.signIn()
        u = { api: c.api, id, email }
        users.set(label, u)
      }
      return u
    },
    signedOut: () => client(null, null).api,
  }
}

describeApiContract('real client + server (PGlite)', realHarness, { describe, it, expect }, {
  skip: {
    'ai: reportOutcome rejects an invalid outcome with invalid_input': 'createApp mounts /ai only from #99 (B1.6)',
    'ai: reportOutcome on an unknown job is not_found': 'createApp mounts /ai only from #99 (B1.6)',
  },
})
