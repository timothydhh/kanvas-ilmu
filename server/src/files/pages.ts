import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * Page images for uploaded PDFs (#186): each page drawn to a WebP, so the sub-canvas can show the real page.
 * pdf.js draws onto @napi-rs/canvas (pdf.js's own optional dependency, prebuilt for Linux and macOS).
 * Slides (PPTX, PPT) and Word files are first turned into a PDF by LibreOffice (`soffice`), when the server has it
 * (the Docker image installs it); without it they get no pages and the app keeps its text cards.
 */
export const MAX_RENDERED_PAGES = 30
/** Wide enough for a page-sized popup, small enough to keep each image near 100 KB. */
export const PAGE_WIDTH_PX = 1200

export interface RenderedPage {
  page: number
  width: number
  height: number
  image: Uint8Array
}

let pdfjsRoot: string | undefined
function assetDir(name: string): string {
  pdfjsRoot ??= dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  return join(pdfjsRoot, name) + '/'
}

/** The first `maxPages` pages of a PDF as WebP images, `PAGE_WIDTH_PX` wide (never scaled up more than 3x). */
export async function renderPdfPages(bytes: Uint8Array, maxPages = MAX_RENDERED_PAGES): Promise<RenderedPage[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const { createCanvas } = await import('@napi-rs/canvas')
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    verbosity: pdfjs.VerbosityLevel.ERRORS,
    cMapUrl: assetDir('cmaps'),
    standardFontDataUrl: assetDir('standard_fonts'),
  })
  const doc = await task.promise
  try {
    const out: RenderedPage[] = []
    for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
      const page = await doc.getPage(n)
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: Math.min(3, PAGE_WIDTH_PX / base.width) })
      const width = Math.round(viewport.width)
      const height = Math.round(viewport.height)
      const canvas = createCanvas(width, height)
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, width, height)
      // pdf.js types its canvas as the DOM's; @napi-rs/canvas implements the same 2D API.
      type RenderParams = Parameters<typeof page.render>[0]
      await page.render({ canvas: canvas as unknown as RenderParams['canvas'], canvasContext: ctx as unknown as RenderParams['canvasContext'], viewport } as RenderParams).promise
      out.push({ page: n, width, height, image: new Uint8Array(await canvas.encode('webp', 80)) })
      page.cleanup()
    }
    return out
  } finally {
    await task.destroy()
  }
}

/** MIME types LibreOffice turns into a PDF before drawing. */
export const CONVERTIBLE: Record<string, string> = {
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
}

let sofficeFound: Promise<string | null> | undefined
/** The LibreOffice binary (`SOFFICE_PATH`, else `soffice` on the PATH), or null when the server has none. */
export function findSoffice(): Promise<string | null> {
  sofficeFound ??= new Promise((resolve) => {
    const bin = process.env.SOFFICE_PATH || 'soffice'
    execFile(bin, ['--version'], { timeout: 20_000 }, (err) => resolve(err ? null : bin))
  })
  return sofficeFound
}

// One conversion at a time: LibreOffice takes a few hundred MB, and the free plan has 512 MB.
let queue: Promise<unknown> = Promise.resolve()

/** Converts a PPTX/PPT/DOCX to PDF with LibreOffice. Throws if LibreOffice is missing, fails or takes over 2 minutes. */
export function convertToPdf(bytes: Uint8Array, ext: string): Promise<Uint8Array> {
  const run = async () => {
    const bin = await findSoffice()
    if (!bin) throw new Error('LibreOffice (soffice) is not installed on this server')
    const dir = await mkdtemp(join(tmpdir(), 'knot-convert-'))
    try {
      const input = join(dir, `deck.${ext}`)
      await writeFile(input, bytes)
      await new Promise<void>((resolve, reject) => {
        execFile(
          bin,
          [`-env:UserInstallation=file://${join(dir, 'profile')}`, '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', dir, input],
          { timeout: 120_000 },
          (err) => (err ? reject(err) : resolve()),
        )
      })
      return new Uint8Array(await readFile(join(dir, 'deck.pdf')))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  const next = queue.then(run, run)
  queue = next.catch(() => undefined)
  return next
}

/** What the manifest keeps for each drawn page. */
export interface PageInfo {
  page: number
  width: number
  height: number
}

export interface PagesFile {
  id: string
  project_id: string
  mime_type: string
  storage_path: string
}

/** Where a file's page images and manifest live: `<project>/<file>.pages/`. */
export const pagesDir = (file: Pick<PagesFile, 'id' | 'project_id'>) => `${file.project_id}/${file.id}.pages`

/** Whether the server can draw this file's pages at all (PDF always; slides and Word only with LibreOffice). */
export async function canDrawPages(mime: string): Promise<boolean> {
  if (mime === 'application/pdf') return true
  return Boolean(CONVERTIBLE[mime]) && Boolean(await findSoffice())
}

/** The stored page list, or null if the pages haven't been drawn yet. */
export async function storedPages(storage: { get(path: string): Promise<Uint8Array> }, file: Pick<PagesFile, 'id' | 'project_id'>): Promise<PageInfo[] | null> {
  try {
    return JSON.parse(new TextDecoder().decode(await storage.get(`${pagesDir(file)}/manifest.json`))) as PageInfo[]
  } catch {
    return null
  }
}

const drawing = new Map<string, Promise<PageInfo[]>>()

/**
 * Draws and stores a file's pages once, sharing one run between everyone who asks (the upload job and viewers).
 * Resolves the page list; [] when the file can't be drawn (the failure is logged, and the next call tries again).
 */
export function drawFilePages(
  storage: { get(path: string): Promise<Uint8Array>; put(path: string, bytes: Uint8Array, contentType: string): Promise<void> },
  file: PagesFile,
): Promise<PageInfo[]> {
  const running = drawing.get(file.id)
  if (running) return running
  const run = (async () => {
    const stored = await storedPages(storage, file)
    if (stored) return stored
    try {
      const original = await storage.get(file.storage_path)
      const convert = CONVERTIBLE[file.mime_type]
      const pages = await renderPdfPages(convert ? await convertToPdf(original, convert) : original)
      for (const p of pages) await storage.put(`${pagesDir(file)}/${p.page}.webp`, p.image, 'image/webp')
      const list = pages.map(({ page, width, height }) => ({ page, width, height }))
      await storage.put(`${pagesDir(file)}/manifest.json`, new TextEncoder().encode(JSON.stringify(list)), 'application/json')
      return list
    } catch (e) {
      console.error(`could not draw the pages of file ${file.id}:`, e)
      return []
    }
  })().finally(() => drawing.delete(file.id))
  drawing.set(file.id, run)
  return run
}

/** The background task that draws a file's pages after upload (#186), so they're ready when someone opens them. */
export const RENDER_PAGES_TASK = 'render_pages'

/** Runs `render_pages` tasks on the queue: looks the file up and draws its pages (#186). */
export function registerRenderPagesJob(
  queue: { handle(kind: string, fn: (job: { payload: unknown }) => Promise<void>): void },
  deps: { sql: { query<R>(text: string, params?: unknown[]): Promise<{ rows: R[] }> }; storage: Parameters<typeof drawFilePages>[0] },
): void {
  queue.handle(RENDER_PAGES_TASK, async (job) => {
    const fileId = (job.payload as { fileId?: unknown } | null)?.fileId
    if (typeof fileId !== 'string') return
    const { rows } = await deps.sql.query<PagesFile & { status: string }>(
      `select id, project_id, mime_type, storage_path, status from files where id = $1`, [fileId])
    const file = rows[0]
    if (!file || file.status !== 'ready' || !(await canDrawPages(file.mime_type))) return
    await drawFilePages(deps.storage, file)
  })
}
