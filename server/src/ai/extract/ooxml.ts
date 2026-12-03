import { Unzip, UnzipInflate, unzipSync, type UnzipFileInfo } from 'fflate'
import type { AiFile } from '../ports'
import { ExtractError, normalizeText, type ExtractLimits, type PageCollector } from './core'

// PPTX and DOCX are zip files of XML parts. We read only the parts that hold text, with a
// token scanner instead of a full XML parser: we need the text runs, not the document tree.

const SLIDE = /^ppt\/slides\/slide(\d+)\.xml$/

/** Reads slide text and speaker notes into `pages`, one page per slide. Returns the slide count. */
export function extractPptx(file: AiFile, pages: PageCollector, limits: ExtractLimits, signal?: AbortSignal): number {
  const names = listEntries(file, limits)
  const slides = slideOrder(file, names, limits)
  // Notes are found through each slide's relationships part.
  const relsOf = (slide: string) => slide.replace(/([^/]+)$/, '_rels/$1.rels')
  const parts = readParts(file, names, [...slides, ...slides.map(relsOf)], limits)
  const notesOf = new Map<string, string>()
  for (const slide of slides) {
    const rels = parts.get(relsOf(slide))
    const target = rels && relationships(rels).find((r) => r.type.endsWith('/notesSlide'))?.target
    if (target) notesOf.set(slide, resolvePart(slide, target))
  }
  const notes = readParts(file, names, [...notesOf.values()], limits, totalSize(names, [...parts.keys()]))

  for (const [i, slide] of slides.entries()) {
    signal?.throwIfAborted()
    const xml = parts.get(slide)
    let text = xml ? xmlText(xml, DRAWING) : ''
    const notesPart = notesOf.get(slide)
    const notesXml = notesPart && notes.get(notesPart)
    const spoken = notesXml ? notesText(notesXml) : ''
    if (spoken) text += `${text ? '\n\n' : ''}Speaker notes:\n${spoken}`
    if (!pages.add(i + 1, normalizeText(text))) break
  }
  return slides.length
}

/** Reads the body of a Word document into one page without a number. */
export function extractDocx(file: AiFile, pages: PageCollector, limits: ExtractLimits): void {
  const names = listEntries(file, limits)
  const xml = readParts(file, names, ['word/document.xml'], limits).get('word/document.xml')
  if (xml === undefined) throw new ExtractError('unreadable', `Can't read ${file.name}. The file may be damaged.`)
  pages.add(null, normalizeText(xmlText(xml, WORD)))
}

/** Slide parts in presentation order, so slide N is the Nth slide the user sees. */
function slideOrder(file: AiFile, names: Map<string, UnzipFileInfo>, limits: ExtractLimits): string[] {
  const parts = readParts(file, names, ['ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels'], limits)
  const presentation = parts.get('ppt/presentation.xml')
  const rels = parts.get('ppt/_rels/presentation.xml.rels')
  if (presentation && rels) {
    const targets = new Map(relationships(rels).map((r) => [r.id, resolvePart('ppt/presentation.xml', r.target)]))
    const ordered = [...presentation.matchAll(/<p:sldId\b[^>]*>/g)]
      .map((m) => targets.get(attr(m[0], 'r:id') ?? ''))
      .filter((name): name is string => !!name && names.has(name))
    if (ordered.length) return [...new Set(ordered)]
  }
  // No usable presentation part: fall back to the file numbers, compared as numbers (2 before 10).
  return [...names.keys()]
    .filter((name) => SLIDE.test(name))
    .sort((a, b) => Number(SLIDE.exec(a)![1]) - Number(SLIDE.exec(b)![1]))
}

/** Entry names and sizes from the zip's directory, without inflating anything. */
function listEntries(file: AiFile, limits: ExtractLimits): Map<string, UnzipFileInfo> {
  const names = new Map<string, UnzipFileInfo>()
  // Counted per entry, not per name: a forged directory can repeat one name endlessly.
  let entries = 0
  try {
    unzipSync(file.bytes, {
      filter: (info) => {
        if (++entries > limits.maxZipEntries) throw new ExtractError('too_large', `${file.name} has too many parts to read.`)
        names.set(info.name, info)
        return false
      },
    })
  } catch (err) {
    if (err instanceof ExtractError) throw err
    throw new ExtractError('unreadable', `Can't read ${file.name}. The file may be damaged.`)
  }
  return names
}

// Compressed bytes fed to the inflater per step. Deflate expands at most about 1,032 times,
// so one step makes at most about 17 MB before the output is counted again.
const ZIP_STEP = 16 * 1024

/**
 * Inflates the named parts as UTF-8 strings. A hostile file can fake the sizes in the zip's
 * directory, so the real output is counted while inflating and reading stops once it passes the cap.
 */
function readParts(file: AiFile, names: Map<string, UnzipFileInfo>, wanted: string[], limits: ExtractLimits, alreadyRead = 0): Map<string, string> {
  const tooLarge = () => new ExtractError('too_large', `${file.name} is too large to read.`)
  const damaged = () => new ExtractError('unreadable', `Can't read ${file.name}. The file may be damaged.`)
  const want = new Set(wanted.filter((name) => names.has(name)))
  // The declared sizes still turn away an honest oversized file before any inflating.
  if (alreadyRead + totalSize(names, [...want]) > limits.maxXmlBytes) throw tooLarge()

  const parts = new Map<string, { chunks: Uint8Array[]; done: boolean }>()
  let read = alreadyRead
  let failure: ExtractError | undefined
  const unzip = new Unzip((entry) => {
    if (!want.has(entry.name) || parts.has(entry.name)) return
    const part = { chunks: [] as Uint8Array[], done: false }
    parts.set(entry.name, part)
    entry.ondata = (err, data, final) => {
      if (failure) return
      if (err) {
        failure = damaged()
        return
      }
      read += data.length
      if (read > limits.maxXmlBytes) {
        failure = tooLarge()
        entry.terminate()
        return
      }
      part.chunks.push(data)
      part.done = final
    }
    entry.start()
  })
  unzip.register(UnzipInflate)
  try {
    for (let at = 0; at < file.bytes.length && !failure; at += ZIP_STEP) {
      unzip.push(file.bytes.subarray(at, at + ZIP_STEP), at + ZIP_STEP >= file.bytes.length)
    }
  } catch {
    failure ??= damaged()
  }
  if (failure) throw failure
  // A part that started but never finished means the file was cut short.
  if ([...parts.values()].some((p) => !p.done)) throw damaged()

  const decoder = new TextDecoder()
  return new Map([...parts].map(([name, p]) => [name, decoder.decode(concat(p.chunks))]))
}

function concat(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

function totalSize(names: Map<string, UnzipFileInfo>, parts: string[]): number {
  return parts.reduce((sum, name) => sum + (names.get(name)?.originalSize ?? 0), 0)
}

interface Relationship {
  id: string
  type: string
  target: string
}

function relationships(xml: string): Relationship[] {
  return [...xml.matchAll(/<Relationship\b[^>]*>/g)].map((m) => ({ id: attr(m[0], 'Id') ?? '', type: attr(m[0], 'Type') ?? '', target: attr(m[0], 'Target') ?? '' }))
}

/** A relationship target is relative to the folder of the part that names it, unless it starts with '/'. */
function resolvePart(from: string, target: string): string {
  const path = target.startsWith('/') ? target.slice(1).split('/') : [...from.split('/').slice(0, -1), ...target.split('/')]
  const out: string[] = []
  for (const segment of path) {
    if (segment === '..') out.pop()
    else if (segment && segment !== '.') out.push(segment)
  }
  return out.join('/')
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name.replace(':', '\\:')}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag)
  return m ? decodeXml(m[1] ?? m[2]) : undefined
}

interface TextTags {
  paragraph: string
  text: string
  lineBreaks: string[]
  tab?: string
}

const DRAWING: TextTags = { paragraph: 'a:p', text: 'a:t', lineBreaks: ['a:br'] }
const WORD: TextTags = { paragraph: 'w:p', text: 'w:t', lineBreaks: ['w:br', 'w:cr'], tab: 'w:tab' }

const TOKEN = /<(\/?)([A-Za-z_][\w.-]*(?::[\w.-]+)?)([^>]*?)(\/?)>|([^<]+)/g

/**
 * The text runs of a DrawingML or WordprocessingML part, one line per paragraph.
 * Text outside `<a:t>` / `<w:t>` is markup or metadata and is skipped, and so are slide number
 * fields, which would otherwise put a stray number on every slide.
 */
function xmlText(xml: string, tags: TextTags): string {
  const lines: string[] = []
  let line = ''
  let inText = false
  let skipping = 0
  for (const m of xml.matchAll(TOKEN)) {
    const [, closing, name, attrs, selfClosing, chars] = m
    if (chars !== undefined) {
      if (inText && !skipping) line += decodeXml(chars)
    } else if (closing) {
      if (name === tags.text) inText = false
      else if (name === 'a:fld' && skipping) skipping--
      else if (name === tags.paragraph) {
        lines.push(line)
        line = ''
      }
    } else if (selfClosing) {
      if (tags.lineBreaks.includes(name)) line += '\n'
      else if (name === tags.tab) line += '\t'
    } else if (name === tags.text) inText = true
    else if (name === 'a:fld' && (skipping || /\stype\s*=\s*["']slidenum["']/.test(attrs))) skipping++
  }
  lines.push(line)
  return lines.filter((l) => l.trim()).join('\n')
}

/** The speaker's text in a notes slide: the body placeholder, not the slide image or number. */
function notesText(xml: string): string {
  const shapes = xml.match(/<p:sp\b[\s\S]*?<\/p:sp>/g) ?? []
  return normalizeText(
    shapes
      .filter((shape) => /<p:ph\b[^>]*\stype\s*=\s*["']body["']/.test(shape))
      .map((shape) => xmlText(shape, DRAWING))
      .join('\n'),
  )
}

const NAMED_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, ref: string) => {
    if (ref[0] !== '#') return NAMED_ENTITIES[ref] ?? whole
    const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
}
