import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { TextItem } from 'pdfjs-dist/types/src/display/api'
import type { AiFile } from '../ports'
import { ExtractError, normalizeText, type PageCollector } from './core'

/** Reads a PDF's text layer page by page into `pages`. Returns the page count of the whole file. */
export async function extractPdf(file: AiFile, pages: PageCollector, signal?: AbortSignal): Promise<number> {
  // Loaded on first use: pdf.js is large, and most requests never touch a PDF.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = pdfjs.getDocument({
    // A copy, because pdf.js may take ownership of the buffer it is given.
    data: file.bytes.slice(),
    verbosity: pdfjs.VerbosityLevel.ERRORS,
    // Some CJK and non-embedded fonts need these tables to map glyphs back to text.
    cMapUrl: assetDir('cmaps'),
    standardFontDataUrl: assetDir('standard_fonts'),
    disableFontFace: true,
    useSystemFonts: false,
  })
  try {
    let doc
    try {
      doc = await task.promise
    } catch (err) {
      if (err instanceof pdfjs.PasswordException) throw new ExtractError('unreadable', `${file.name} is password protected. Upload a copy without a password.`)
      throw new ExtractError('unreadable', `Can't read ${file.name}. The file may be damaged.`)
    }
    for (let n = 1; n <= doc.numPages; n++) {
      signal?.throwIfAborted()
      if (!pages.inTime()) break
      let text = ''
      try {
        const page = await doc.getPage(n)
        const content = await page.getTextContent()
        text = joinItems(content.items.filter((item): item is TextItem => 'str' in item))
        page.cleanup()
      } catch {
        // One broken page shouldn't cost the rest of the document; it reads as a page without text.
      }
      if (!pages.add(n, text)) break
    }
    return doc.numPages
  } finally {
    await task.destroy()
  }
}

let pdfjsRoot: string | undefined

function assetDir(name: string): string {
  pdfjsRoot ??= dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  return join(pdfjsRoot, name) + '/'
}

/**
 * Joins pdf.js text items into lines and paragraphs. pdf.js marks most line ends, but not the
 * blank space between paragraphs or every gap between words, so both come from item positions.
 */
export function joinItems(items: TextItem[]): string {
  let text = ''
  let last: { y: number; end: number; size: number } | null = null
  let lineEnded = false
  for (const item of items) {
    if (!item.str) {
      lineEnded ||= item.hasEOL
      continue
    }
    const x = item.transform[4]
    const y = item.transform[5]
    const size = Math.abs(item.height) || Math.hypot(item.transform[2], item.transform[3]) || 1
    if (last) {
      // PDF y grows up the page, so a positive drop means the next line down.
      const drop = last.y - y
      if (lineEnded || Math.abs(drop) > Math.min(size, last.size) * 0.5) {
        text += drop > Math.max(size, last.size) * 1.8 ? '\n\n' : '\n'
      } else if (x - last.end > size * 0.15 && !/\s$/.test(text) && !/^\s/.test(item.str)) {
        text += ' '
      }
    }
    text += item.str
    lineEnded = item.hasEOL
    last = { y, end: x + item.width, size }
  }
  return normalizeText(text)
}
