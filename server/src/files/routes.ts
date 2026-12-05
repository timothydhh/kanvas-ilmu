import type { Hono } from 'hono'
import type { FileRef, FileStatus, Role } from '../../../src/shared/api'
import type { AppEnv } from '../app'
import type { requireUser } from '../auth'
import type { Sql } from '../db/sql'
import { HttpError } from '../errors'
import type { ObjectStorage } from './storage'
import { CONVERTIBLE, convertToPdf, findSoffice, renderPdfPages } from './pages'
import type { FilePage } from '../../../src/shared/api'

/**
 * Files (Track B, B1.3), the storage half. Text extraction is Track C's (C1.2) and will move
 * `status` from 'ready' through 'processing' once it exists.
 *   POST /projects/:id/files   multipart/form-data, field `file` (editor and up) → C-2 FileRef
 *   GET  /files/:id                                                (viewer and up) → C-2 FileRef
 *   GET  /files/:id/pages   (viewer and up) → C-2 FilePage[]: rendered page images of a PDF, or of a PPTX/PPT/DOCX when LibreOffice is installed (#186); [] otherwise
 * `url` is a signed URL valid for 1 hour; ask again for a fresh one.
 */

/** What can be uploaded: course material and images. Checked by declared type and file extension. */
export const ALLOWED_TYPES: Record<string, string[]> = {
  'application/pdf': ['pdf'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
  'application/vnd.ms-powerpoint': ['ppt'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
  'text/markdown': ['md', 'markdown'],
  'text/plain': ['txt', 'md'],
}
const SIGNED_URL_SEC = 3600
const RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A safe object name: no path separators or control characters, at most 120 chars, extension kept. */
export function safeName(name: string): string {
  const clean = name.normalize('NFC').replace(/[/\\\u0000-\u001f\u007f]+/g, '_').replace(/^\.+/, '').trim()
  return (clean || 'file').slice(-120)
}

/** The allowed type for an extension, preferring the most specific one (`.md` → text/markdown). */
export function typeForExtension(ext: string): string | undefined {
  return Object.keys(ALLOWED_TYPES).find((t) => ALLOWED_TYPES[t].includes(ext))
}

/**
 * `afterUpload` runs once a document is stored and readable, as the uploader: the app queues text extraction
 * there (C1.2, #125). It must not fail the upload, so its errors are only logged. Images are skipped.
 */
export function registerFileRoutes(
  app: Hono<AppEnv>,
  auth: ReturnType<typeof requireUser>,
  sql: Sql | null,
  storage: ObjectStorage | null,
  maxBytes: number,
  afterUpload?: (userId: string, fileId: string) => Promise<unknown>,
) {
  const deps = () => {
    if (!sql || !storage) throw new HttpError('offline', 'file storage is not configured on this server', undefined, 503)
    return { sql, storage }
  }

  async function requireRole(projectId: string, userId: string, min: Role) {
    if (!UUID.test(projectId)) throw new HttpError('not_found', 'project not found')
    const { rows } = await deps().sql.query<{ role: Role }>(`select role from project_members where project_id = $1 and user_id = $2`, [projectId, userId])
    const role = rows[0]?.role
    if (!role) throw new HttpError('not_found', 'project not found')
    if (RANK[role] < RANK[min]) throw new HttpError('forbidden', `this needs the ${min} role`)
  }

  type Row = { id: string; project_id: string; name: string; mime_type: string; size_bytes: string | number; page_count: number | null; status: FileStatus; storage_path: string }
  const toRef = async (r: Row): Promise<FileRef> => ({
    id: r.id,
    projectId: r.project_id,
    name: r.name,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes),
    ...(r.page_count != null ? { pageCount: r.page_count } : {}),
    status: r.status,
    url: await deps().storage.signedUrl(r.storage_path, SIGNED_URL_SEC),
  })
  const COLS = 'id, project_id, name, mime_type, size_bytes, page_count, status, storage_path'

  app.post('/projects/:id/files', auth, async (c) => {
    const user = c.get('user')
    const projectId = c.req.param('id')
    await requireRole(projectId, user.id, 'editor')
    const form = await c.req.parseBody().catch(() => {
      throw new HttpError('invalid_input', 'send the file as multipart/form-data in a field named "file"')
    })
    const file = form.file
    if (!(file instanceof File)) throw new HttpError('invalid_input', 'send the file as multipart/form-data in a field named "file"')
    if (file.size === 0) throw new HttpError('invalid_input', 'the file is empty')
    if (file.size > maxBytes) throw new HttpError('invalid_input', `files can be at most ${Math.round(maxBytes / 1048576)} MB`, undefined, 413)
    const ext = file.name.includes('.') ? (file.name.split('.').pop()?.toLowerCase() ?? '') : ''
    let type = (file.type || '').split(';')[0].trim().toLowerCase()
    // Browsers send an empty or generic type for extensions the OS doesn't map (.md, or
    // .docx/.pptx without Office installed): then the extension decides.
    if (!type || type === 'application/octet-stream') type = typeForExtension(ext) ?? type
    if (!ALLOWED_TYPES[type]?.includes(ext)) {
      throw new HttpError('invalid_input', 'this file type is not supported: use PDF, slides (pptx/ppt), docx, images, Markdown or text', undefined, 415)
    }

    const { sql, storage } = deps()
    const name = safeName(file.name)
    const { rows } = await sql.query<{ id: string }>(
      `insert into files (project_id, name, mime_type, size_bytes, status, storage_path, created_by)
       values ($1, $2, $3, $4, 'uploading', '', $5) returning id`,
      [projectId, name, type, file.size, user.id],
    )
    const id = rows[0].id
    // Ids only: Supabase rejects many characters people use in file names (#, %, [], accents,
    // CJK, U+202F in macOS screenshot names). The display name lives in `files.name`.
    const path = `${projectId}/${id}.${ext}`
    try {
      await storage.put(path, new Uint8Array(await file.arrayBuffer()), type)
    } catch (e) {
      await sql.query(`update files set status = 'failed' where id = $1`, [id])
      throw e
    }
    const done = await sql.query<Row>(`update files set status = 'ready', storage_path = $2 where id = $1 returning ${COLS}`, [id, path])
    if (afterUpload && !type.startsWith('image/')) {
      await afterUpload(user.id, id).catch((e: unknown) => console.error(`could not queue text extraction for file ${id}:`, e))
    }
    return c.json(await toRef(done.rows[0]), 201)
  })

  app.get('/files/:id', auth, async (c) => {
    const user = c.get('user')
    const id = c.req.param('id')
    if (!UUID.test(id)) throw new HttpError('not_found', 'file not found')
    const { rows } = await deps().sql.query<Row>(`select ${COLS} from files where id = $1`, [id])
    if (!rows[0]) throw new HttpError('not_found', 'file not found')
    await requireRole(rows[0].project_id, user.id, 'viewer').catch((e) => {
      throw e instanceof HttpError && e.code === 'not_found' ? new HttpError('not_found', 'file not found') : e
    })
    if (rows[0].status !== 'ready' && rows[0].status !== 'processing') throw new HttpError('not_found', 'file not found')
    return c.json(await toRef(rows[0]))
  })

  // Drawn on first request and kept next to the file: `<project>/<file>.pages/<n>.webp` plus a manifest.
  const rendering = new Map<string, Promise<Omit<FilePage, 'imageUrl'>[]>>()
  app.get('/files/:id/pages', auth, async (c) => {
    const user = c.get('user')
    const id = c.req.param('id')
    if (!UUID.test(id)) throw new HttpError('not_found', 'file not found')
    const { sql, storage } = deps()
    const { rows } = await sql.query<Row>(`select ${COLS} from files where id = $1`, [id])
    const file = rows[0]
    if (!file || (file.status !== 'ready' && file.status !== 'processing')) throw new HttpError('not_found', 'file not found')
    await requireRole(file.project_id, user.id, 'viewer').catch((e) => {
      throw e instanceof HttpError && e.code === 'not_found' ? new HttpError('not_found', 'file not found') : e
    })
    const convert = CONVERTIBLE[file.mime_type]
    if (file.mime_type !== 'application/pdf' && !(convert && (await findSoffice()))) return c.json([] as FilePage[])

    const dir = `${file.project_id}/${file.id}.pages`
    const pageList = async (): Promise<Omit<FilePage, 'imageUrl'>[]> => {
      try {
        return JSON.parse(new TextDecoder().decode(await storage.get(`${dir}/manifest.json`))) as Omit<FilePage, 'imageUrl'>[]
      } catch {
        let pages
        try {
          const original = await storage.get(file.storage_path)
          pages = await renderPdfPages(convert ? await convertToPdf(original, convert) : original)
        } catch (e) {
          console.error(`could not render the pages of file ${file.id}:`, e)
          return []
        }
        for (const p of pages) await storage.put(`${dir}/${p.page}.webp`, p.image, 'image/webp')
        const list = pages.map(({ page, width, height }) => ({ page, width, height }))
        await storage.put(`${dir}/manifest.json`, new TextEncoder().encode(JSON.stringify(list)), 'application/json')
        return list
      }
    }
    // Two viewers opening the same new file share one rendering.
    let pending = rendering.get(file.id)
    if (!pending) {
      pending = pageList().finally(() => rendering.delete(file.id))
      rendering.set(file.id, pending)
    }
    const list = await pending
    const out: FilePage[] = await Promise.all(list.map(async (p) => ({ ...p, imageUrl: await storage.signedUrl(`${dir}/${p.page}.webp`, SIGNED_URL_SEC) })))
    return c.json(out)
  })
}
