import type { AiFile } from '../ports'
import { EXTRACT_LIMITS, ExtractError, PageCollector, type Extraction, type ExtractOptions } from './core'
import { extractDocx, extractPptx } from './ooxml'
import { extractPdf } from './pdf'

export { EXTRACT_LIMITS, ExtractError, type ExtractedPage, type Extraction, type ExtractFailure, type ExtractLimits, type ExtractOptions } from './core'

/** Part of the outline cache key (C1.9): bump it when the extracted text changes, so old outlines miss. */
export const EXTRACTOR_VERSION = 'extract-1'

type Format = 'pdf' | 'pptx' | 'docx' | 'text' | 'ppt' | 'image' | 'unknown'

const FORMAT_BY_MIME: Record<string, Format> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/markdown': 'text',
}

const FORMAT_BY_EXTENSION: Record<string, Format> = {
  pdf: 'pdf',
  pptx: 'pptx',
  docx: 'docx',
  ppt: 'ppt',
  md: 'text',
  markdown: 'text',
  txt: 'text',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  gif: 'image',
}

function formatOf(file: AiFile): Format {
  const mime = file.mimeType.split(';')[0].trim().toLowerCase()
  if (FORMAT_BY_MIME[mime]) return FORMAT_BY_MIME[mime]
  if (mime.startsWith('text/')) return 'text'
  if (mime.startsWith('image/')) return 'image'
  // Storage may only know a generic type such as application/octet-stream.
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase()
  return (ext && FORMAT_BY_EXTENSION[ext]) || 'unknown'
}

/** An image by its type or name. Its text is read by a vision model (`vision/read.ts`), never by `extractText`. */
export function isImageFile(file: AiFile): boolean {
  return formatOf(file) === 'image'
}

/** The text of an uploaded file, page by page. Throws ExtractError for files that can't be read. */
export async function extractText(file: AiFile, options: ExtractOptions = {}): Promise<Extraction> {
  const limits = { ...EXTRACT_LIMITS, ...options.limits }
  const pages = new PageCollector(limits, options.now)
  const format = formatOf(file)
  switch (format) {
    case 'pdf': {
      const pageCount = await extractPdf(file, pages, options.signal)
      if (pages.timedOut && !pages.pages.length) throw new ExtractError('too_large', `${file.name} took too long to open. Try a smaller file, or split it into parts.`)
      return { pages: pages.pages, unit: 'page', pageCount, truncated: pages.truncated, timedOut: pages.timedOut }
    }
    case 'pptx': {
      const pageCount = extractPptx(file, pages, limits, options.signal)
      return { pages: pages.pages, unit: 'slide', pageCount, truncated: pages.truncated, timedOut: pages.timedOut }
    }
    case 'docx':
      extractDocx(file, pages, limits)
      return { pages: pages.pages, unit: null, pageCount: null, truncated: pages.truncated, timedOut: pages.timedOut }
    case 'text': {
      // A character is at most 4 bytes, so this prefix still holds more than maxChars characters.
      const bytes = file.bytes.subarray(0, limits.maxChars * 4)
      // Spaces are left alone: indentation is how a Markdown outline nests.
      const text = new TextDecoder().decode(bytes).replace(/\r\n?/g, '\n').replace(/\x00/g, '').replace(/\n{3,}/g, '\n\n')
      pages.add(null, text.trim())
      return { pages: pages.pages, unit: null, pageCount: null, truncated: pages.truncated, timedOut: pages.timedOut }
    }
    case 'ppt':
      throw new ExtractError('unsupported', `${file.name} is an old PowerPoint file. Save it as .pptx and upload it again.`)
    case 'image':
      // Reading an image costs a model call. That happens only when a map is made from it (C2.4), never here,
      // so the background `extract_file` task stores nothing for an image and spends nothing on it.
      throw new ExtractError('unsupported', `${file.name} is an image. Its text is read by the AI when you make a map from it, not ahead of time.`)
    case 'unknown':
      throw new ExtractError('unsupported', `Can't read ${file.name}: this file type isn't supported.`)
  }
}
