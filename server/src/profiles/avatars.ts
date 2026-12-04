/**
 * Profile photos (U17). A **public** Supabase Storage bucket `avatars`, so `<img src>` works anywhere
 * (presence cursors, member lists) without signing. Paths carry a random id, so they can't be guessed
 * or listed by a user id alone. The bucket is created on first use.
 */
export interface AvatarStore {
  /** Stores the image and returns its public URL. */
  put(userId: string, bytes: Uint8Array, contentType: string): Promise<string>
}

export const AVATAR_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024

export function supabaseAvatars(opts: { url: string; serviceKey: string; fetch?: typeof fetch; bucket?: string }): AvatarStore {
  const base = opts.url.replace(/\/+$/, '')
  const bucket = opts.bucket ?? 'avatars'
  const fetchImpl = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a))
  const headers = { apikey: opts.serviceKey, authorization: `Bearer ${opts.serviceKey}` }
  let ready: Promise<void> | null = null
  const ensureBucket = () =>
    (ready ??= (async () => {
      const res = await fetchImpl(`${base}/storage/v1/bucket`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ id: bucket, name: bucket, public: true, file_size_limit: MAX_AVATAR_BYTES, allowed_mime_types: Object.keys(AVATAR_TYPES) }),
      })
      // 400/409 "already exists" is fine.
      if (!res.ok && res.status !== 400 && res.status !== 409) throw new Error(`could not create the avatars bucket (HTTP ${res.status})`)
    })().catch((e) => {
      ready = null
      throw e
    }))
  return {
    async put(userId, bytes, contentType) {
      await ensureBucket()
      const path = `${userId}/${crypto.randomUUID()}.${AVATAR_TYPES[contentType]}`
      const res = await fetchImpl(`${base}/storage/v1/object/${bucket}/${path}`, {
        method: 'POST',
        headers: { ...headers, 'content-type': contentType, 'cache-control': 'max-age=31536000' },
        body: bytes,
      })
      if (!res.ok) throw new Error(`avatar upload failed (HTTP ${res.status})`)
      return `${base}/storage/v1/object/public/${bucket}/${path}`
    },
  }
}

/** For development and tests: keeps the bytes in memory. */
export function memoryAvatars(): AvatarStore & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>()
  return {
    objects,
    async put(userId, bytes, contentType) {
      const url = `memory://avatars/${userId}/${crypto.randomUUID()}.${AVATAR_TYPES[contentType]}`
      objects.set(url, bytes)
      return url
    },
  }
}
