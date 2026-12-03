/// <reference types="vite/client" />
import type { KanvasApi } from '../shared/api'
import { createMockApi } from './mockApi'
import { supabaseAuth } from './real/auth'
import { createRealApi } from './real/client'
import { browserStorage } from './storage'

export { createMockApi, type MockApi, type MockApiControls, type MockApiOptions } from './mockApi'
export { browserStorage, memoryStorage, type KeyValueStorage } from './storage'
export { createRealApi, type RealApiOptions } from './real/client'

/**
 * The one place the app picks an API implementation.
 * VITE_API=mock → local mock (localStorage). `npm run dev` uses it by default.
 * VITE_API=real → Track B's server at VITE_API_URL, signing in with Supabase (VITE_SUPABASE_URL,
 * VITE_SUPABASE_ANON_KEY: the public anon key, safe in the browser). A production build without VITE_API throws.
 */
export function createApi(): KanvasApi {
  const mode = import.meta.env.VITE_API ?? (import.meta.env.DEV ? 'mock' : undefined)
  if (mode === 'mock') return createMockApi({ storage: browserStorage(), latencyMs: 150, seedDemo: true })
  if (mode === 'real') {
    const { VITE_API_URL: baseUrl, VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: anonKey } = import.meta.env
    const missing = Object.entries({ VITE_API_URL: baseUrl, VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: anonKey }).filter(([, v]) => !v).map(([k]) => k)
    if (missing.length) throw new Error(`VITE_API=real needs ${missing.join(', ')}.`)
    return createRealApi({ baseUrl, auth: supabaseAuth({ url, anonKey }) })
  }
  throw new Error('No API configured. Set VITE_API=mock or VITE_API=real.')
}
