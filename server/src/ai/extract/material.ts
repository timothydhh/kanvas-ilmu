import type { AiFile } from '../ports'
import { cutText, ExtractError } from './core'
import { extractText } from './index'

export { ExtractError } from './core'

/** How much of a file goes into one outline prompt. Longer files are cut, with a warning. */
export const MATERIAL_MAX_CHARS = 60_000

export interface FileMaterial {
  /** The file's text, each page or slide headed by a marker such as `[page 3]`. */
  text: string
  /** The marker's word, when the file has pages. */
  pages?: 'page' | 'slide'
}

/**
 * The start of a file's text for the outline prompt, with page markers so the model can say
 * where each idea came from (C1.6). Throws ExtractError when there is nothing to read.
 */
export async function fileMaterial(
  file: AiFile,
  options: { maxChars?: number; signal?: AbortSignal } = {},
): Promise<{ material: FileMaterial; shown: number[]; warning?: string }> {
  const max = options.maxChars ?? MATERIAL_MAX_CHARS
  // Reading stops at the budget, so a long PDF costs only the pages that fit.
  const extraction = await extractText(file, { limits: { maxChars: max }, signal: options.signal })
  const { unit } = extraction
  const parts: string[] = []
  // The pages the model sees, so grounding can drop any other page it names.
  const shown: number[] = []
  let used = 0
  let cut = false
  let lastPage: number | null = null
  for (const { page, text } of extraction.pages) {
    if (!text) continue
    const marker = unit && page !== null ? `[${unit} ${page}]\n` : ''
    const room = max - used - (parts.length ? 2 : 0) - marker.length
    const body = cutText(text, room)
    if (!body) {
      cut = true
      break
    }
    parts.push(marker + body)
    if (marker && page !== null) shown.push(page)
    used += (parts.length > 1 ? 2 : 0) + marker.length + body.length
    lastPage = page
    if (body.length < text.length) {
      cut = true
      break
    }
  }
  if (!parts.length) {
    const hint = unit === 'page' ? ' Scanned pages need text recognition, which isn\'t available yet.' : ''
    throw new ExtractError('unreadable', `No text found in ${file.name}.${hint}`)
  }

  const material: FileMaterial = unit ? { text: parts.join('\n\n'), pages: unit } : { text: parts.join('\n\n') }
  if (!cut && !extraction.truncated) return { material, shown }
  const covered =
    unit && lastPage !== null
      ? `${unit}s 1 to ${lastPage}${extraction.pageCount ? ` of ${extraction.pageCount}` : ''}`
      : 'only its first part'
  return { material, shown, warning: `${file.name} is long, so this map covers ${covered}.` }
}
