import { describe, expect, it } from 'vitest'
import { createMockApi } from '../api'
import { createAuthStore } from './authStore'

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('authStore', () => {
  it('starts loading, then signed out', async () => {
    const store = createAuthStore(createMockApi())
    expect(store.getState().status).toBe('loading')
    await tick()
    expect(store.getState()).toMatchObject({ status: 'signedOut', session: null })
  })
  it('signs in and out, notifying subscribers', async () => {
    const store = createAuthStore(createMockApi())
    await tick()
    let calls = 0
    store.subscribe(() => calls++)
    await store.signInWithEmail('ana@example.com')
    expect(store.getState()).toMatchObject({ status: 'signedIn', busy: false, error: null, emailSentTo: null })
    expect(store.getState().session?.user.email).toBe('ana@example.com')
    await store.signOut()
    expect(store.getState().status).toBe('signedOut')
    expect(calls).toBeGreaterThan(2)
  })
  it('restores an existing session', async () => {
    const api = createMockApi()
    await api.auth.signInWithGoogle()
    const store = createAuthStore(api)
    await tick()
    expect(store.getState().status).toBe('signedIn')
  })
  it('maps failures to string keys', async () => {
    const api = createMockApi()
    const store = createAuthStore(api)
    await tick()
    await store.signInWithEmail('nope')
    expect(store.getState()).toMatchObject({ status: 'signedOut', error: 'auth.email.invalid' })
    api.mock.setOffline(true)
    await store.signInWithEmail('ana@example.com')
    expect(store.getState().error).toBe('common.error.offline')
    api.mock.setOffline(false)
    await store.signInWithEmail('ana@example.com')
    expect(store.getState().error).toBeNull()
  })
  it('says to check email when the link flow has not signed us in yet', async () => {
    const api = createMockApi()
    // Real client: the magic link resolves first, the session arrives later.
    api.auth.signInWithEmail = async () => {}
    const store = createAuthStore(api)
    await tick()
    await store.signInWithEmail(' ana@example.com ')
    expect(store.getState()).toMatchObject({ status: 'signedOut', emailSentTo: 'ana@example.com' })
  })
  it('stops reacting after dispose', async () => {
    const api = createMockApi()
    const store = createAuthStore(api)
    await tick()
    store.dispose()
    await api.auth.signInWithGoogle()
    expect(store.getState().status).toBe('signedOut')
  })
})
