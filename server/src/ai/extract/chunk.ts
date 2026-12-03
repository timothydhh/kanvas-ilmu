import { isHighSurrogate, type ExtractedPage } from './core'

export interface Chunk {
  /** 0-based position across the whole file. */
  index: number
  /** The page or slide the text is on. A chunk never spans two pages. */
  page: number | null
  text: string
}

export interface ChunkOptions {
  /** A chunk this long is closed at the next boundary. */
  target?: number
  /** No chunk is longer than this. */
  max?: number
}

export const CHUNK_TARGET = 1_500
export const CHUNK_MAX = 2_000

// Coarsest boundary first: a piece that is still too long is split at the next level down.
const LEVELS: { split: RegExp; join: string }[] = [
  { split: /\n\s*\n/, join: '\n\n' },
  { split: /\n/, join: '\n' },
  { split: /(?<=[.!?;:])\s+/, join: ' ' },
  { split: /\s+/, join: ' ' },
]

interface Piece {
  text: string
  /** What goes between this piece and the one before it in the same chunk. */
  join: string
}

/** Splits pages into chunks on paragraph, line and sentence boundaries. Same input, same chunks. */
export function chunkPages(pages: ExtractedPage[], options: ChunkOptions = {}): Chunk[] {
  const max = Math.max(1, options.max ?? CHUNK_MAX)
  const target = Math.min(max, options.target ?? CHUNK_TARGET)
  const chunks: Chunk[] = []
  for (const { page, text } of pages) {
    const pieces: Piece[] = []
    split(text.trim(), max, 0, '', pieces)
    let current = ''
    for (const piece of pieces) {
      if (current && (current.length >= target || current.length + piece.join.length + piece.text.length > max)) {
        chunks.push({ index: chunks.length, page, text: current })
        current = ''
      }
      current = current ? current + piece.join + piece.text : piece.text
    }
    if (current) chunks.push({ index: chunks.length, page, text: current })
  }
  return chunks
}

function split(text: string, max: number, level: number, join: string, out: Piece[]): void {
  if (!text) return
  if (text.length <= max) {
    out.push({ text, join })
    return
  }
  if (level === LEVELS.length) {
    // A single "word" longer than a chunk, such as a long URL: cut it, but not inside a character.
    for (let start = 0; start < text.length; ) {
      let end = Math.min(start + max, text.length)
      if (end < text.length && end - start > 1 && isHighSurrogate(text.charCodeAt(end - 1))) end--
      out.push({ text: text.slice(start, end), join: start ? '' : join })
      start = end
    }
    return
  }
  const parts = text.split(LEVELS[level].split).map((p) => p.trim()).filter(Boolean)
  parts.forEach((part, i) => split(part, max, level + 1, i ? LEVELS[level].join : join, out))
}
