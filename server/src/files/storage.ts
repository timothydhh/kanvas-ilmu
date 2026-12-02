/**
 * Object storage for uploaded files (B1.3). One small interface so the routes don't care where
 * bytes live: Supabase Storage in production (decision 0001), memory in tests.
 * Buckets are private; browsers only ever get short-lived signed URLs.
 */
export interface ObjectStorage {
  put(path: string, bytes: Uint8Array, contentType: string): Promise<void>
  /** The object's bytes (for text extraction, Track C's `FilesPort.get`). */
  get(path: string): Promise<Uint8Array>
  /** A URL that works without credentials for `expiresInSec` seconds. */
  signedUrl(path: string, expiresInSec: number): Promise<string>
  remove(path: string): Promise<void>
}

/**
 * Keys Supabase Storage accepts (`isValidKey` in supabase/storage). Anything else is a 400
 * InvalidKey, so keys are built from ids only and `memoryStorage` enforces the same rule.
 */
export const STORAGE_KEY = /^[A-Za-z0-9_/!.*'() &$=@;:+,?-]+$/

const TIMEOUT_MS = 30_000

export class StorageError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message)
    this.name = 'StorageError'
  }
}

/** Supabase Storage over its REST API, using the service role key (server only). */
export function supabaseStorage(opts: { url: string; serviceKey: string; bucket: string; fetch?: typeof fetch }): ObjectStorage {
  const base = `${opts.url.replace(/\/+$/, '')}/storage/v1`
  const f = opts.fetch ?? fetch
  const headers = { Authorization: `Bearer ${opts.serviceKey}`, apikey: opts.serviceKey }
  const objectUrl = (path: string) => `${base}/object/${encodeURIComponent(opts.bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`

  return {
    async put(path, bytes, contentType) {
      const res = await f(objectUrl(path), {
        method: 'POST',
        headers: { ...headers, 'Content-Type': contentType, 'x-upsert': 'false' },
        body: bytes,
        signal: AbortSignal.timeout(TIMEOUT_MS * 4),
      })
      if (!res.ok) throw new StorageError(`upload failed (${res.status})`, res.status)
    },
    async get(path) {
      const res = await f(objectUrl(path).replace('/object/', '/object/authenticated/'), { headers, signal: AbortSignal.timeout(TIMEOUT_MS * 4) })
      if (!res.ok) throw new StorageError(`download failed (${res.status})`, res.status)
      return new Uint8Array(await res.arrayBuffer())
    },
    async signedUrl(path, expiresInSec) {
      const res = await f(objectUrl(path).replace('/object/', '/object/sign/'), {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresIn: expiresInSec }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!res.ok) throw new StorageError(`signing failed (${res.status})`, res.status)
      const { signedURL } = (await res.json()) as { signedURL: string }
      return `${base}${signedURL}`
    },
    async remove(path) {
      const res = await f(objectUrl(path), { method: 'DELETE', headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!res.ok && res.status !== 404) throw new StorageError(`delete failed (${res.status})`, res.status)
    },
  }
}

/** In-memory storage for tests and local development. */
export function memoryStorage(): ObjectStorage & { objects: Map<string, { bytes: Uint8Array; contentType: string }> } {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>()
  return {
    objects,
    async put(path, bytes, contentType) {
      if (!STORAGE_KEY.test(path)) throw new StorageError(`invalid key: ${path}`, 400)
      if (objects.has(path)) throw new StorageError('object already exists', 409)
      objects.set(path, { bytes, contentType })
    },
    async get(path) {
      const o = objects.get(path)
      if (!o) throw new StorageError('not found', 404)
      return o.bytes
    },
    async signedUrl(path, expiresInSec) {
      if (!objects.has(path)) throw new StorageError('not found', 404)
      return `memory://${path}?expires=${expiresInSec}`
    },
    async remove(path) {
      objects.delete(path)
    },
  }
}
