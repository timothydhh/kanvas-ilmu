import { strToU8, zipSync } from 'fflate'
import type { TextItem } from 'pdfjs-dist/types/src/display/api'
import { describe, expect, it } from 'vitest'
import { EXTRACT_LIMITS, ExtractError, extractText } from './index'
import { fileMaterial } from './material'
import { joinItems } from './pdf'
import { aiFile, makeDocx, makePdf, makePptx, MIME } from './testFiles'

/** A clock that moves `step` ms each time it is read. */
function ticking(step: number): () => number {
  let t = 0
  return () => (t += step)
}

async function failure(promise: Promise<unknown>): Promise<ExtractError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  if (!(err instanceof ExtractError)) throw new Error(`expected an ExtractError, got ${String(err)}`)
  return err
}

describe('extractText: PDF', () => {
  it('keeps 1-based page numbers, empty pages included, and joins lines and paragraphs', async () => {
    const pdf = makePdf([['Photosynthesis basics', 'Light reactions happen in the thylakoid.', '', 'Calvin cycle (dark reactions) fixes carbon.'], [], ['Page three text']])
    const out = await extractText(aiFile('bio.pdf', MIME.pdf, pdf))
    expect(out).toEqual({
      unit: 'page',
      pageCount: 3,
      truncated: false,
      timedOut: false,
      pages: [
        { page: 1, text: 'Photosynthesis basics\nLight reactions happen in the thylakoid.\n\nCalvin cycle (dark reactions) fixes carbon.' },
        { page: 2, text: '' },
        { page: 3, text: 'Page three text' },
      ],
    })
  })

  it('leaves the caller its bytes', async () => {
    const file = aiFile('bio.pdf', MIME.pdf, makePdf([['Hello']]))
    await extractText(file)
    expect(file.bytes.byteLength).toBe(file.sizeBytes)
  })

  it('stops at the character cap and says so, without shifting page numbers', async () => {
    const pages = Array.from({ length: 6 }, (_, i) => [`Page ${i + 1} says something about cells and energy.`])
    const out = await extractText(aiFile('long.pdf', MIME.pdf, makePdf(pages)), { limits: { maxChars: 120 } })
    expect(out.truncated).toBe(true)
    expect(out.pageCount).toBe(6)
    expect(out.pages.map((p) => p.page)).toEqual([1, 2, 3])
    expect(out.pages.reduce((n, p) => n + p.text.length, 0)).toBeLessThanOrEqual(120)
    expect(out.pages[2].text.startsWith('Page 3')).toBe(true)
  })

  it('stops at the page cap', async () => {
    const out = await extractText(aiFile('long.pdf', MIME.pdf, makePdf([['a'], ['b'], ['c']])), { limits: { maxPages: 2 } })
    expect(out).toMatchObject({ truncated: true, pageCount: 3, pages: [{ page: 1 }, { page: 2 }] })
  })

  it('stops at the time limit before the next page, keeps the pages read and says why', async () => {
    const pages = Array.from({ length: 5 }, (_, i) => [`Page ${i + 1}`])
    const out = await extractText(aiFile('long.pdf', MIME.pdf, makePdf(pages)), { now: ticking(10_000) })
    // The limit is 30 s and each look at the clock moves it 10 s: pages 1 and 2 start in time, page 3 doesn't.
    expect(out).toMatchObject({ truncated: true, timedOut: true, pageCount: 5, pages: [{ page: 1 }, { page: 2 }] })
  })

  it('calls a PDF that took the whole limit to open too large', async () => {
    const err = await failure(extractText(aiFile('huge.pdf', MIME.pdf, makePdf([['a'], ['b']])), { now: ticking(60_000) }))
    expect(err).toMatchObject({ reason: 'too_large', message: 'huge.pdf took too long to open. Try a smaller file, or split it into parts.' })
  })

  it('calls a damaged PDF unreadable', async () => {
    const err = await failure(extractText(aiFile('broken.pdf', MIME.pdf, strToU8('%PDF-1.4 not really'))))
    expect(err.reason).toBe('unreadable')
    expect(err.message).toBe("Can't read broken.pdf. The file may be damaged.")
  })

  it('stops when the signal is aborted', async () => {
    const controller = new AbortController()
    controller.abort(new Error('stop'))
    await expect(extractText(aiFile('bio.pdf', MIME.pdf, makePdf([['a']])), { signal: controller.signal })).rejects.toThrow('stop')
  })
})

describe('joinItems', () => {
  const item = (str: string, x: number, y: number, width = str.length * 5, hasEOL = false): TextItem => ({
    str,
    dir: 'ltr',
    transform: [10, 0, 0, 10, x, y],
    width,
    height: 10,
    fontName: 'F1',
    hasEOL,
  })

  it('adds a space where a gap separates words on one line, and none inside a word', () => {
    expect(joinItems([item('Photo', 0, 700, 25), item('synthesis', 25, 700, 45), item('needs', 75, 700), item('light', 105, 700)])).toBe('Photosynthesis needs light')
  })

  it('starts a line when the baseline drops, and a paragraph when it drops by a blank line', () => {
    expect(joinItems([item('One', 0, 700), item('two', 0, 688), item('Three', 0, 650)])).toBe('One\ntwo\n\nThree')
  })

  it('keeps a superscript on its line and follows end-of-line marks, even on empty items', () => {
    expect(joinItems([item('E = mc', 0, 700, 30), item('2', 30, 704, 5), item('', 0, 0, 0, true), item('Next', 0, 700)])).toBe('E = mc2\nNext')
  })
})

describe('extractText: PPTX', () => {
  it('numbers slides 1 to 10 in numeric order when there is no presentation part', async () => {
    const slides = Array.from({ length: 10 }, (_, i) => ({ paragraphs: [`Slide ${i + 1} title`] }))
    const out = await extractText(aiFile('deck.pptx', MIME.pptx, makePptx(slides, { withoutPresentation: true })))
    expect(out.unit).toBe('slide')
    expect(out.pageCount).toBe(10)
    expect(out.pages.map((p) => [p.page, p.text])).toEqual(slides.map((s, i) => [i + 1, s.paragraphs[0]]))
  })

  it('follows the presentation order, not the file names', async () => {
    const pptx = makePptx([{ paragraphs: ['Written first'] }, { paragraphs: ['Shown first'] }], { order: [1, 0] })
    const out = await extractText(aiFile('deck.pptx', MIME.pptx, pptx))
    expect(out.pages).toEqual([
      { page: 1, text: 'Shown first' },
      { page: 2, text: 'Written first' },
    ])
  })

  it('reads paragraphs, entities and speaker notes, and skips slide number fields', async () => {
    const pptx = makePptx([{ paragraphs: ['Cells & energy', 'ATP <stores> energy'], notes: 'Ask about mitochondria.' }, { paragraphs: [] }])
    const out = await extractText(aiFile('deck.pptx', MIME.pptx, pptx))
    expect(out.pages).toEqual([
      { page: 1, text: 'Cells & energy\nATP <stores> energy\n\nSpeaker notes:\nAsk about mitochondria.' },
      { page: 2, text: '' },
    ])
  })

  it('reads every slide whatever the clock says, since the size caps already bound the work', async () => {
    const out = await extractText(aiFile('d.pptx', MIME.pptx, makePptx([{ paragraphs: ['One'] }, { paragraphs: ['Two'] }])), { now: ticking(60_000) })
    expect(out).toMatchObject({ truncated: false, timedOut: false, pages: [{ page: 1 }, { page: 2 }] })
  })

  it('refuses a zip with more entries than the cap', async () => {
    const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`ppt/media/image${i}.png`, strToU8('x')]))
    const err = await failure(extractText(aiFile('deck.pptx', MIME.pptx, zipSync(files)), { limits: { maxZipEntries: 10 } }))
    expect(err.reason).toBe('too_large')
  })

  it('refuses XML that inflates past the cap', async () => {
    const pptx = makePptx([{ paragraphs: ['x'.repeat(5_000)] }])
    const err = await failure(extractText(aiFile('bomb.pptx', MIME.pptx, pptx), { limits: { maxXmlBytes: 2_000 } }))
    expect(err).toMatchObject({ reason: 'too_large', message: 'bomb.pptx is too large to read.' })
  })

  it('reads the real text when the zip directory understates a part, since only the real output is capped', async () => {
    const zip = zipSync({ 'word/document.xml': strToU8(`<w:document><w:body><w:p><w:r><w:t>${'a'.repeat(50_000)}</w:t></w:r></w:p></w:body></w:document>`) })
    // Rewrite the uncompressed size in the central directory entry to 100 bytes.
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    for (let at = zip.length - 22; at >= 0; at--) {
      if (view.getUint32(at, true) === 0x02014b50) {
        view.setUint32(at + 24, 100, true)
        break
      }
    }
    const out = await extractText(aiFile('liar.docx', MIME.docx, zip))
    expect(out.pages[0].text).toBe('a'.repeat(50_000))
  })

  it('calls a file that is not a zip unreadable', async () => {
    const err = await failure(extractText(aiFile('deck.pptx', MIME.pptx, strToU8('not a zip'))))
    expect(err.reason).toBe('unreadable')
  })
})

describe('extractText: other formats', () => {
  it('drops a lone surrogate from an entity, so the text can be stored, and keeps real emoji', async () => {
    const xml = '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>A&#xD800;&#x1F600;B&#xDC00;</w:t></w:r></w:p></w:body></w:document>'
    const docx = zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'word/document.xml': strToU8(xml) })
    const out = await extractText(aiFile('notes.docx', MIME.docx, docx))
    expect(out.pages).toEqual([{ page: null, text: 'A\u{1F600}B' }])
    expect(encodeURIComponent(out.pages[0].text)).toBeTruthy() // throws on a lone surrogate
  })

  it('reads a Word document as one page without a number, one line per paragraph', async () => {
    const out = await extractText(aiFile('notes.docx', MIME.docx, makeDocx(['Heading', 'First   paragraph.', '', 'Second &amp; last.'])))
    expect(out).toEqual({ unit: null, pageCount: null, truncated: false, timedOut: false, pages: [{ page: null, text: 'Heading\nFirst paragraph.\nSecond &amp; last.' }] })
  })

  it('reads Markdown and plain text as UTF-8, with Windows line ends fixed and indentation kept', async () => {
    const out = await extractText(aiFile('notes.md', MIME.md, strToU8('\uFEFF# Sel\r\n\r\n\r\n\r\n- Mitokondria\r\n  - menghasilkan ATP\r\n')))
    expect(out.pages).toEqual([{ page: null, text: '# Sel\n\n- Mitokondria\n  - menghasilkan ATP' }])
  })

  it('cuts long text at the character cap', async () => {
    const out = await extractText(aiFile('big.txt', MIME.txt, strToU8('word '.repeat(100))), { limits: { maxChars: 52 } })
    expect(out.truncated).toBe(true)
    expect(out.pages[0].text.length).toBeLessThanOrEqual(52)
    expect(out.pages[0].text.endsWith('word')).toBe(true)
  })

  it('falls back to the file extension when the type is generic', async () => {
    const out = await extractText(aiFile('deck.pptx', 'application/octet-stream', makePptx([{ paragraphs: ['Hi'] }])))
    expect(out.unit).toBe('slide')
  })

  it.each([
    ['photo.png', MIME.png, 'photo.png is an image. Its text is read by the AI when you make a map from it, not ahead of time.'],
    ['old.ppt', MIME.ppt, 'old.ppt is an old PowerPoint file. Save it as .pptx and upload it again.'],
    ['data.bin', 'application/octet-stream', "Can't read data.bin: this file type isn't supported."],
  ])('says %s is unsupported', async (name, mime, message) => {
    const err = await failure(extractText(aiFile(name, mime, new Uint8Array([1, 2, 3]))))
    expect(err).toMatchObject({ reason: 'unsupported', message })
  })

  it('has caps a real course file stays well inside', () => {
    expect(EXTRACT_LIMITS).toEqual({ maxChars: 2_000_000, maxPages: 2_000, maxZipEntries: 20_000, maxXmlBytes: 16 * 1024 * 1024, maxMs: 30_000 })
  })
})

describe('fileMaterial', () => {
  it('marks each page with text and skips empty ones', async () => {
    const { material, shown, warning } = await fileMaterial(aiFile('bio.pdf', MIME.pdf, makePdf([['One'], [], ['Three']])))
    expect(material).toEqual({ text: '[page 1]\nOne\n\n[page 3]\nThree', pages: 'page' })
    expect(shown).toEqual([1, 3])
    expect(warning).toBeUndefined()
  })

  it('marks slides as slides and leaves files without pages unmarked', async () => {
    expect((await fileMaterial(aiFile('d.pptx', MIME.pptx, makePptx([{ paragraphs: ['Hi'] }])))).material).toEqual({ text: '[slide 1]\nHi', pages: 'slide' })
    expect((await fileMaterial(aiFile('n.txt', MIME.txt, strToU8('Plain notes'))))).toEqual({ material: { text: 'Plain notes' }, shown: [], pages: [{ page: null, text: 'Plain notes' }] })
  })

  it('keeps within the budget and says which pages the map covers', async () => {
    const pages = Array.from({ length: 10 }, (_, i) => [`Page ${i + 1} ${'text '.repeat(15)}`])
    const { material, shown, warning } = await fileMaterial(aiFile('long.pdf', MIME.pdf, makePdf(pages)), { maxChars: 250 })
    expect(material.text.length).toBeLessThanOrEqual(250)
    expect(material.text.startsWith('[page 1]\nPage 1')).toBe(true)
    const last = Math.max(...[...material.text.matchAll(/\[page (\d+)\]/g)].map((m) => Number(m[1])))
    expect(shown).toEqual(Array.from({ length: last }, (_, i) => i + 1))
    expect(warning).toBe(`long.pdf is long, so this map covers pages 1 to ${last} of 10.`)
  })

  it('says when the time limit cut the read short, and marks the read so its map is not cached', async () => {
    const pages = Array.from({ length: 5 }, (_, i) => [`Page ${i + 1}`])
    const out = await fileMaterial(aiFile('slow.pdf', MIME.pdf, makePdf(pages)), { now: ticking(20_000) })
    expect(out).toEqual({
      material: { text: '[page 1]\nPage 1', pages: 'page' },
      shown: [1],
      pages: [{ page: 1, text: 'Page 1' }],
      timedOut: true,
      warning: 'slow.pdf took too long to read in full, so this map covers page 1 of 5.',
    })
  })

  it('says a file without text has nothing to read', async () => {
    const err = await failure(fileMaterial(aiFile('scan.pdf', MIME.pdf, makePdf([[], []]))))
    expect(err).toMatchObject({ reason: 'unreadable', message: "No text found in scan.pdf. Scanned pages need text recognition, which isn't available yet." })
  })
})

/** Sets every uncompressed-size field in the zip's headers to `size`, the way a forged file lies about its parts. */
function fakeSizes(zip: Uint8Array, size: number): Uint8Array {
  const out = zip.slice()
  const view = new DataView(out.buffer)
  for (let at = 0; at + 4 <= out.length; at++) {
    const sig = view.getUint32(at, true)
    if (sig === 0x04034b50) view.setUint32(at + 22, size, true)
    else if (sig === 0x02014b50) view.setUint32(at + 24, size, true)
  }
  return out
}

describe('zip parts that lie about their size', () => {
  it('stops inflating once the real output passes the cap, instead of trusting the directory', async () => {
    // 40 MB of XML squeezed into a small file whose headers claim 100 bytes.
    const bytes = fakeSizes(zipSync({ 'word/document.xml': new Uint8Array(40 * 1024 * 1024) }), 100)
    const started = performance.now()
    const err = await failure(extractText(aiFile('bomb.docx', MIME.docx, bytes)))
    expect(err).toMatchObject({ reason: 'too_large', message: 'bomb.docx is too large to read.' })
    // Reading all 40 MB took seconds before; stopping at the cap is a fraction of that.
    expect(performance.now() - started).toBeLessThan(2000)
  })

  it('still reads an honest document whose headers are correct', async () => {
    const { pages } = await extractText(aiFile('ok.docx', MIME.docx, makeDocx(['Hello', 'World'])))
    expect(pages.map((p) => p.text).join('\n')).toContain('World')
  })
})
