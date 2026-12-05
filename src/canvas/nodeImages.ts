/**
 * Local images for media nodes — lets a user manually fill an image placeholder
 * from their own device, with no backend.
 *
 * A real uploaded file would live in the file API (`fields.fileId`, server URL),
 * but that needs Track B. A data URL is too big for the shared `content`/`url`
 * fields, so a locally-picked image is kept in the browser (localStorage, keyed
 * by board + node) and rendered when present. An external image URL the user
 * pastes is small enough to persist on the board via `fields.url` instead; the
 * component prefers the local image, then `fields.url`, then the placeholder.
 *
 * Pure storage helpers here; never throws (private mode / quota).
 */

const KEY = (boardId: string) => `knot.nodeImages.${boardId}`

/** All local node images for a board: nodeId -> data URL. */
export function loadNodeImages(boardId: string, storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): Record<string, string> {
  if (!storage) return {}
  try {
    const raw = storage.getItem(KEY(boardId))
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string' && v.startsWith('data:image/')) out[k] = v
    return out
  } catch {
    return {}
  }
}

export function saveNodeImages(boardId: string, images: Record<string, string>, storage: Pick<Storage, 'setItem'> | undefined = safeStorage()): void {
  if (!storage) return
  try {
    storage.setItem(KEY(boardId), JSON.stringify(images))
  } catch {
    /* quota or private mode: the image just won't persist across reloads */
  }
}

/** The media sources the file dialog accepts, and the paste/drop guard. */
export const IMAGE_MIME = /^image\//
export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml'

/** Largest local image we keep (bytes of the data URL). Bigger ones are rejected with a message. */
export const MAX_LOCAL_IMAGE_BYTES = 3_000_000

/** Read a File/Blob as a data URL. Rejects on read error. Browser-only. */
export function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('Could not read the image'))
    r.readAsDataURL(file)
  })
}

/** True if the data URL is small enough to keep locally. */
export const withinLimit = (dataUrl: string): boolean => dataUrl.length <= MAX_LOCAL_IMAGE_BYTES

/** A quick check that a pasted string is a usable image URL (http(s) or data:image). */
export function isImageUrl(s: string): boolean {
  const t = s.trim()
  return /^https?:\/\/\S+/i.test(t) || t.startsWith('data:image/')
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined
  } catch {
    return undefined
  }
}
