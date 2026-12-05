import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/**
 * Page images for uploaded PDFs (#186): each page drawn to a WebP, so the sub-canvas can show the real page.
 * pdf.js draws onto @napi-rs/canvas (pdf.js's own optional dependency, prebuilt for Linux and macOS).
 * PPTX isn't drawn here: that needs LibreOffice, which the free Render plan can't run; those files get no pages.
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
