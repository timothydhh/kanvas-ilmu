/** Minimal key-value storage, so the mock API runs in the browser (localStorage), in tests (memory), or anywhere else. */
export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function memoryStorage(): KeyValueStorage {
  const m = new Map<string, string>()
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  }
}

/** localStorage when it works (it can throw in private mode or on the server), memory otherwise. */
export function browserStorage(): KeyValueStorage {
  try {
    const ls = globalThis.localStorage
    const probe = '__kanvas_probe__'
    ls.setItem(probe, '1')
    ls.removeItem(probe)
    return ls
  } catch {
    return memoryStorage()
  }
}
