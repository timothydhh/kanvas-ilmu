/**
 * Session state for the app (A0.4). Plain TypeScript so it is easy to test;
 * `AuthProvider` exposes it to React. Talks only to `KanvasApi.auth`.
 */
import { isApiError, type KanvasApi, type Session } from '../shared/api'
import type { StringKey } from '../i18n'

export type AuthStatus = 'loading' | 'signedIn' | 'signedOut'

export interface AuthState {
  status: AuthStatus
  session: Session | null
  /** Set after a magic-link request resolves without a session: "check your email". */
  emailSentTo: string | null
  /** A string key for the last failed action, ready for `t()`. */
  error: StringKey | null
  /** An action (sign-in) is running. */
  busy: boolean
}

export interface AuthStore {
  getState(): AuthState
  subscribe(cb: () => void): () => void
  signInWithEmail(email: string): Promise<void>
  signInWithGoogle(): Promise<void>
  signOut(): Promise<void>
  /** Stop listening to the API. */
  dispose(): void
}

function errorKey(e: unknown): StringKey {
  if (isApiError(e)) {
    if (e.code === 'invalid_input') return 'auth.email.invalid'
    if (e.code === 'offline') return 'common.error.offline'
    if (e.code === 'unauthorized') return 'auth.error.unauthorized'
  }
  return 'common.error.generic'
}

export function createAuthStore(api: KanvasApi): AuthStore {
  let state: AuthState = { status: 'loading', session: null, emailSentTo: null, error: null, busy: false }
  const listeners = new Set<() => void>()
  let disposed = false

  const set = (patch: Partial<AuthState>) => {
    state = { ...state, ...patch }
    listeners.forEach((cb) => cb())
  }
  const setSession = (session: Session | null) => {
    if (disposed) return
    set({ session, status: session ? 'signedIn' : 'signedOut', ...(session ? { emailSentTo: null, error: null } : {}) })
  }

  const off = api.auth.onSessionChange(setSession)
  api.auth.getSession().then(
    (s) => { if (state.status === 'loading') setSession(s) },
    () => { if (state.status === 'loading') setSession(null) },
  )

  async function act(fn: () => Promise<void>, onOk?: () => void) {
    if (state.busy) return
    set({ busy: true, error: null })
    try {
      await fn()
      onOk?.()
    } catch (e) {
      set({ error: errorKey(e) })
    } finally {
      set({ busy: false })
    }
  }

  return {
    getState: () => state,
    subscribe(cb) {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    signInWithEmail: (email) =>
      act(() => api.auth.signInWithEmail(email), () => {
        if (state.status !== 'signedIn') set({ emailSentTo: email.trim() })
      }),
    signInWithGoogle: () => act(() => api.auth.signInWithGoogle()),
    signOut: () => act(() => api.auth.signOut()),
    dispose() {
      disposed = true
      off()
    },
  }
}
