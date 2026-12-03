import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import type { ApiError, SaveStatus, Session } from '../../shared/api'
import type { AuthAdapter, AuthEvent } from './auth'
import { toSession, supabaseAuth } from './auth'
import { createRealApi } from './client'

type Call = { method: string; url: string; body: unknown; auth: string | null }

function fakeServer(respond: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    const c = { method: init?.method ?? 'GET', url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: headers.get('Authorization') }
    calls.push(c)
    return respond(c)
  }) as unknown as typeof globalThis.fetch
  return { fetch: fetchFn, calls }
}

type TokenSource = string | null | (() => Promise<string | null>)

function fakeAuth(token: TokenSource = 'tok') {
  let listener: ((s: Session | null, e: AuthEvent) => void) | null = null
  const auth: AuthAdapter = {
    getSession: async () => null,
    accessToken: typeof token === 'function' ? token : async () => token,
    signInWithEmail: async () => {},
    signInWithGoogle: async () => {},
    signOut: async () => {},
    onSessionChange(cb) {
      listener = cb
      return () => (listener = null)
    },
  }
  return { auth, emit: (s: Session | null, e: AuthEvent) => listener?.(s, e) }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const api = (respond: (c: Call) => Response | Promise<Response>, token: TokenSource = 'tok') => {
  const server = fakeServer(respond)
  const a = fakeAuth(token)
  return { ...server, ...a, api: createRealApi({ baseUrl: 'https://api.test/', auth: a.auth, fetch: server.fetch }) }
}

describe('real C-2 client (B1.1)', () => {
  it('maps calls to the server routes with the bearer token', async () => {
    const { api: c, calls } = api(() => json({}))
    await c.workspaces.list()
    await c.projects.list('w1', { folderId: null, pinned: true, limit: 5 })
    await c.folders.list('w1', 'archived')
    await c.boards.submitOps({ batchId: 'b1', boardId: 'bd 1' } as never)
    await c.boards.setProgress('bd1', 'n/1', 'mastered')
    await c.sharing.removeMember('p1', 'u1')
    expect(calls.map((x) => `${x.method} ${x.url}`)).toEqual([
      'GET https://api.test/workspaces',
      'GET https://api.test/workspaces/w1/projects?folderId=null&pinned=true&limit=5',
      'GET https://api.test/workspaces/w1/folders?include=archived',
      'POST https://api.test/boards/bd%201/ops',
      'PUT https://api.test/boards/bd1/progress/n%2F1',
      'DELETE https://api.test/projects/p1/members/u1',
    ])
    expect(calls.every((x) => x.auth === 'Bearer tok')).toBe(true)
    expect(calls[4].body).toEqual({ status: 'mastered' })
  })

  it('returns undefined for 204 and passes the server ApiError through', async () => {
    const err: ApiError = { kind: 'api_error', code: 'invalid_batch', message: 'bad', retryable: false, batchErrors: [] }
    const { api: c } = api((x) => (x.url.endsWith('/archive') ? new Response(null, { status: 204 }) : json(err, 422)))
    await expect(c.projects.archive('p1')).resolves.toBeUndefined()
    await expect(c.boards.get('b1')).rejects.toEqual(err)
  })

  it('maps bodiless errors by status, and network failures to offline', async () => {
    const { api: c } = api((x) => (x.url.includes('gone') ? new Response('<html>', { status: 404 }) : Promise.reject(new TypeError('Failed to fetch'))))
    await expect(c.boards.get('gone')).rejects.toMatchObject({ kind: 'api_error', code: 'not_found', retryable: false })
    await expect(c.boards.get('x')).rejects.toMatchObject({ code: 'offline', retryable: true })
  })

  it('rejects with unauthorized when signed out, without calling the server', async () => {
    const { api: c, calls } = api(() => json({}), null)
    await expect(c.workspaces.list()).rejects.toMatchObject({ code: 'unauthorized' })
    expect(calls).toHaveLength(0)
  })

  it('keeps a write retryable when the token refresh hits a network error, and reports offline', async () => {
    const offline: ApiError = { kind: 'api_error', code: 'offline', message: "Can't reach the server.", retryable: true }
    let refreshFails = true
    const { api: c, calls } = api(() => json({ version: 1, duplicate: false }), async () => {
      if (refreshFails) throw offline
      return 'tok'
    })
    await expect(c.boards.submitOps({ boardId: 'b' } as never)).rejects.toMatchObject({ code: 'offline', retryable: true })
    expect(calls).toHaveLength(0)
    expect(c.status.get()).toBe('offline')
    refreshFails = false
    await c.boards.submitOps({ boardId: 'b' } as never)
    expect(c.status.get()).toBe('saved')
  })

  it('a 503 without a body reports offline in the save status', async () => {
    const { api: c } = api(() => new Response('<html>', { status: 503 }))
    await expect(c.projects.update('p', { name: 'x' })).rejects.toMatchObject({ code: 'offline', retryable: true })
    expect(c.status.get()).toBe('offline')
  })

  it('a refused write does not clear an earlier failed save; only a successful write does', async () => {
    let mode: 'server' | 'bad' | 'ok' = 'server'
    const { api: c } = api(() => {
      if (mode === 'server') return json({ kind: 'api_error', code: 'internal', message: 'boom', retryable: true }, 500)
      if (mode === 'bad') return json({ kind: 'api_error', code: 'forbidden', message: 'no', retryable: false }, 403)
      return json({})
    })
    await c.projects.update('p', { name: 'x' }).catch(() => {})
    expect(c.status.get()).toBe('error')
    mode = 'bad'
    await c.projects.update('p', { name: 'x' }).catch(() => {})
    expect(c.status.get()).toBe('error')
    mode = 'ok'
    await c.projects.update('p', { name: 'x' })
    expect(c.status.get()).toBe('saved')
  })

  it('save status: saving while writes are in flight, error only for failures a retry could fix, offline on network loss', async () => {
    let release: (() => void) | undefined
    let mode: 'ok' | 'hold' | 'bad' | 'server' | 'down' = 'hold'
    const { api: c } = api(() => {
      if (mode === 'hold') return new Promise<Response>((r) => (release = () => r(json({ version: 1, duplicate: false }))))
      if (mode === 'bad') return json({ kind: 'api_error', code: 'forbidden', message: 'no', retryable: false }, 403)
      if (mode === 'server') return json({ kind: 'api_error', code: 'internal', message: 'boom', retryable: true }, 500)
      if (mode === 'down') return Promise.reject(new TypeError('Failed to fetch'))
      return json({})
    })
    const seen: SaveStatus[] = []
    c.status.subscribe((s) => seen.push(s))
    const p = c.boards.submitOps({ boardId: 'b' } as never)
    expect(c.status.get()).toBe('saving') // set before the request goes out
    await vi.waitFor(() => expect(release).toBeDefined())
    release!()
    await p
    expect(c.status.get()).toBe('saved')
    mode = 'bad'
    await c.projects.update('p', { name: 'x' }).catch(() => {})
    expect(c.status.get()).toBe('saved') // a refused request isn't a failed save
    mode = 'server'
    await c.projects.update('p', { name: 'x' }).catch(() => {})
    expect(c.status.get()).toBe('error')
    mode = 'down'
    await c.projects.update('p', { name: 'x' }).catch(() => {})
    expect(c.status.get()).toBe('offline')
    mode = 'ok'
    await c.projects.update('p', { name: 'x' })
    expect(c.status.get()).toBe('saved')
    await c.workspaces.list() // reads don't touch it
    // After a network failure it stays 'offline' until a request gets through.
    expect(seen).toEqual(['saving', 'saved', 'saving', 'saved', 'saving', 'error', 'saving', 'offline', 'saved'])
  })

  it('claims email invites after sign-in and passes the session on', async () => {
    const { api: c, calls, emit } = api(() => json({ projectIds: [] }))
    const got: (Session | null)[] = []
    c.auth.onSessionChange((s) => got.push(s))
    const session: Session = { user: { id: 'u', email: 'a@x.co', name: 'a' }, expiresAt: '2026-12-03T00:00:00.000Z' }
    emit(session, 'SIGNED_IN')
    emit(session, 'TOKEN_REFRESHED')
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://api.test/me/claim-invites' })
    expect(got).toEqual([session, session])
  })

  it('claims invites once per user, not on every SIGNED_IN (tab refocus, other tabs)', async () => {
    const { api: c, calls, emit } = api(() => json({ projectIds: [] }))
    c.auth.onSessionChange(() => {})
    const a: Session = { user: { id: 'u', email: 'a@x.co', name: 'a' }, expiresAt: '2026-12-03T00:00:00.000Z' }
    const b: Session = { user: { id: 'v', email: 'b@x.co', name: 'b' }, expiresAt: '2026-12-03T00:00:00.000Z' }
    emit(a, 'SIGNED_IN')
    emit(a, 'SIGNED_IN')
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    emit(null, 'SIGNED_OUT')
    emit(b, 'SIGNED_IN')
    emit(b, 'SIGNED_IN')
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    await new Promise((r) => setTimeout(r, 0))
    expect(calls).toHaveLength(2)
  })

  it('retries the invite claim on the next SIGNED_IN if it failed', async () => {
    let fail = true
    const { api: c, calls, emit } = api(() => (fail ? Promise.reject(new TypeError('Failed to fetch')) : json({ projectIds: [] })))
    c.auth.onSessionChange(() => {})
    const a: Session = { user: { id: 'u', email: 'a@x.co', name: 'a' }, expiresAt: '2026-12-03T00:00:00.000Z' }
    emit(a, 'SIGNED_IN')
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 0))
    fail = false
    emit(a, 'SIGNED_IN')
    await vi.waitFor(() => expect(calls).toHaveLength(2))
  })

  it('uploads with progress over XHR', async () => {
    const sent: { url?: string; auth?: string; body?: FormData } = {}
    const xhr = {
      upload: {} as { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void },
      status: 0,
      responseText: '',
      onload: null as null | (() => void),
      onerror: null as null | (() => void),
      open: (_m: string, url: string) => (sent.url = url),
      setRequestHeader: (_k: string, v: string) => (sent.auth = v),
      send(body: FormData) {
        sent.body = body
        this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 })
        this.status = 201
        this.responseText = JSON.stringify({ id: 'f1', status: 'ready' })
        this.onload?.()
      },
    }
    const c = createRealApi({ baseUrl: 'https://api.test', auth: fakeAuth().auth, fetch: fakeServer(() => json({})).fetch, xhr: () => xhr as unknown as XMLHttpRequest })
    const progress: number[] = []
    const ref = await c.files.upload('p1', new File(['x'], 'a.pdf', { type: 'application/pdf' }), (f) => progress.push(f))
    expect(ref).toMatchObject({ id: 'f1' })
    expect(sent).toMatchObject({ url: 'https://api.test/projects/p1/files', auth: 'Bearer tok' })
    expect(sent.body?.get('file')).toBeInstanceOf(File)
    expect(progress).toEqual([0.5, 1])
  })
})

describe('Supabase auth adapter', () => {
  it('maps a Supabase session to C-2, preferring full_name, then the email', () => {
    const s = toSession({ access_token: 't', expires_at: 1_800_000_000, user: { id: 'u', email: 'ana@x.co', user_metadata: { full_name: 'Ana P', avatar_url: 'https://i/a.png' } } } as never)
    expect(s).toEqual({ user: { id: 'u', email: 'ana@x.co', name: 'Ana P', avatarUrl: 'https://i/a.png' }, expiresAt: new Date(1_800_000_000_000).toISOString() })
    expect(toSession({ user: { id: 'u', email: 'bo@x.co', user_metadata: {} } } as never)?.user.name).toBe('bo')
    expect(toSession(null)).toBeNull()
  })

  it("drops Supabase's INITIAL_SESSION replay, so onSessionChange fires on later changes only", () => {
    let handler!: (event: string, session: unknown) => void
    const client = { auth: { onAuthStateChange: (h: typeof handler) => ((handler = h), { data: { subscription: { unsubscribe: vi.fn() } } }) } }
    const auth = supabaseAuth({ url: 'https://x.supabase.co', anonKey: 'anon', client: client as never })
    const events: string[] = []
    auth.onSessionChange((_s, e) => events.push(e))
    handler('INITIAL_SESSION', null)
    handler('SIGNED_OUT', null)
    expect(events).toEqual(['SIGNED_OUT'])
  })

  const withGetSession = (result: { data: { session: unknown }; error: unknown }) =>
    supabaseAuth({ url: 'https://x.supabase.co', anonKey: 'anon', client: { auth: { getSession: async () => result } } as never })

  it('accessToken: a refresh that failed on the network is a retryable offline error, not signed out', async () => {
    const auth = withGetSession({ data: { session: null }, error: new AuthRetryableFetchError('Failed to fetch', 0) })
    await expect(auth.accessToken()).rejects.toMatchObject({ kind: 'api_error', code: 'offline', retryable: true })
  })

  it('accessToken: null when signed out or the refresh token was rejected', async () => {
    expect(await withGetSession({ data: { session: null }, error: null }).accessToken()).toBeNull()
    expect(await withGetSession({ data: { session: null }, error: new AuthApiError('Invalid Refresh Token', 400, 'refresh_token_not_found') }).accessToken()).toBeNull()
    expect(await withGetSession({ data: { session: { access_token: 't' } }, error: null }).accessToken()).toBe('t')
  })

  it('signOut falls back to this device only when signing out everywhere fails', async () => {
    const signOut = vi.fn(async (o?: { scope?: string }) => ({ error: o?.scope === 'local' ? null : new AuthRetryableFetchError('Failed to fetch', 0) }))
    const auth = supabaseAuth({ url: 'https://x.supabase.co', anonKey: 'anon', client: { auth: { signOut } } as never })
    await auth.signOut()
    expect(signOut.mock.calls.map((c) => c[0])).toEqual([undefined, { scope: 'local' }])
  })

  it('signOut does not fall back when it succeeds', async () => {
    const signOut = vi.fn(async () => ({ error: null }))
    const auth = supabaseAuth({ url: 'https://x.supabase.co', anonKey: 'anon', client: { auth: { signOut } } as never })
    await auth.signOut()
    expect(signOut).toHaveBeenCalledTimes(1)
  })
})
