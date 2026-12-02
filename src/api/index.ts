/// <reference types="vite/client" />
import type { KanvasApi } from '../shared/api'
import { createMockApi } from './mockApi'
import { browserStorage } from './storage'

export { createMockApi, type MockApi, type MockApiControls, type MockApiOptions } from './mockApi'
export { browserStorage, memoryStorage, type KeyValueStorage } from './storage'

/**
 * The one place the app picks an API implementation.
 * VITE_API=mock → local mock (localStorage). `npm run dev` uses it by default until the real client
 * arrives with Track B (B0.2); a production build without VITE_API throws.
 */
export function createApi(): KanvasApi {
  const mode = import.meta.env.VITE_API ?? (import.meta.env.DEV ? 'mock' : undefined)
  if (mode === 'mock') return createMockApi({ storage: browserStorage(), latencyMs: 150, seedDemo: true })
  throw new Error('No API configured. Set VITE_API=mock (the real client is not wired yet).')
}
