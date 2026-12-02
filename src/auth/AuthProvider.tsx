import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { KanvasApi } from '../shared/api'
import { createAuthStore, type AuthState, type AuthStore } from './authStore'

const AuthContext = createContext<AuthStore | null>(null)

export function AuthProvider({ api, children }: { api: KanvasApi; children: ReactNode }) {
  // Created in an effect so React StrictMode's mount/unmount/mount leaves a live store.
  const [store, setStore] = useState<AuthStore | null>(null)
  useEffect(() => {
    const s = createAuthStore(api)
    setStore(s)
    return () => s.dispose()
  }, [api])
  if (!store) return null
  return <AuthContext.Provider value={store}>{children}</AuthContext.Provider>
}

/** Session state plus the sign-in/out actions. */
export function useAuth(): AuthState & Pick<AuthStore, 'signInWithEmail' | 'signInWithGoogle' | 'signOut'> {
  const store = useContext(AuthContext)
  if (!store) throw new Error('useAuth must be used inside <AuthProvider>')
  const state = useSyncExternalStore(store.subscribe, store.getState)
  return { ...state, signInWithEmail: store.signInWithEmail, signInWithGoogle: store.signInWithGoogle, signOut: store.signOut }
}

/** Shows `children` when signed in, the login screen when not, and nothing while the session loads. */
export function RequireAuth({ children, login }: { children: ReactNode; login: ReactNode }) {
  const { status } = useAuth()
  if (status === 'loading') return null
  return <>{status === 'signedIn' ? children : login}</>
}
