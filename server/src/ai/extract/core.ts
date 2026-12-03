export interface ExtractedPage {
  /** 1-based page or slide number, in file order (not a printed page label). null for formats without pages. */
  page: number | null
  text: string
}

export interface Extraction {
  /** In file order. A page without text is kept with `text: ''`, so numbers never shift. */
  pages: ExtractedPage[]
  /** What `page` counts. null for DOCX, Markdown and plain text. */
  unit: 'page' | 'slide' | null
  /** Pages or slides in the whole file, including any a cap stopped us reading. */
  pageCount: number | null
  /** A cap stopped reading before the end of the file. */
  truncated: boolean
  /** The time limit was that cap. It depends on how busy the server was, so another read may get further. */
  timedOut: boolean
}

export interface ExtractLimits {
  /** Characters kept across all pages. */
  maxChars: number
  maxPages: number
  /** Zip entries in a PPTX or DOCX. More than this is refused, not truncated. */
  maxZipEntries: number
  /** Uncompressed XML read from a PPTX or DOCX. More than this is refused: a real deck is far below it. */
  maxXmlBytes: number
  /**
   * Time spent reading a PDF, checked before each page: reading stops there and keeps the pages read so far.
   * pdf.js reads a page without yielding, so one slow page can still run past it. The other formats are bounded by size.
   */
  maxMs: number
}

export const EXTRACT_LIMITS: Readonly<ExtractLimits> = {
  maxChars: 2_000_000,
  maxPages: 2_000,
  maxZipEntries: 20_000,
  maxXmlBytes: 16 * 1024 * 1024,
  maxMs: 30_000,
}

export interface ExtractOptions {
  limits?: Partial<ExtractLimits>
  /** Checked between pages. */
  signal?: AbortSignal
  /** The clock in milliseconds, for tests. */
  now?: () => number
}

/** `unsupported`: a type we can't read yet. `unreadable`: damaged or locked. `too_large`: over a safety cap. */
export type ExtractFailure = 'unsupported' | 'unreadable' | 'too_large'

/** Thrown for files that will never extract, so retrying is pointless. The message is shown to the user. */
export class ExtractError extends Error {
  constructor(
    public readonly reason: ExtractFailure,
    message: string,
  ) {
    super(message)
    this.name = 'ExtractError'
  }
}

/** Collects pages in order and enforces the page, character and time caps. */
export class PageCollector {
  readonly pages: ExtractedPage[] = []
  truncated = false
  timedOut = false
  private chars = 0
  private readonly endsAt: number

  constructor(
    private readonly limits: Pick<ExtractLimits, 'maxChars' | 'maxPages' | 'maxMs'>,
    private readonly now: () => number = Date.now,
  ) {
    this.endsAt = now() + limits.maxMs
  }

  /** Whether there is time to read another page. Ask before each slow one; false means stop and keep what was read. */
  inTime(): boolean {
    if (this.now() < this.endsAt) return true
    this.truncated = this.timedOut = true
    return false
  }

  /** Adds the next page. Returns false once a cap is reached: stop reading then. */
  add(page: number | null, text: string): boolean {
    if (this.pages.length >= this.limits.maxPages || this.chars >= this.limits.maxChars) {
      this.truncated = true
      return false
    }
    const room = this.limits.maxChars - this.chars
    if (text.length > room) {
      text = cutText(text, room)
      this.truncated = true
    }
    this.pages.push({ page, text })
    this.chars += text.length
    return !this.truncated
  }
}

// Half of a surrogate pair on its own: Postgres can't store it, so the chunks port refuses the whole file.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/** Unix line ends, single spaces, trimmed lines, at most one blank line in a row, and always well-formed. */
export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00\xad]/g, '')
    .replace(LONE_SURROGATE, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** At most `max` characters, ending at a space when one is near, never inside a surrogate pair. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text
  let end = Math.max(0, max)
  const space = text.lastIndexOf(' ', end)
  const newline = text.lastIndexOf('\n', end)
  const boundary = Math.max(space, newline)
  if (boundary > end * 0.8) end = boundary
  else if (end > 0 && isHighSurrogate(text.charCodeAt(end - 1))) end--
  return text.slice(0, end).trimEnd()
}

export function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}
