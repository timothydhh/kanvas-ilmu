import { describe, expect, it } from 'vitest'
import { extractText } from '../extract'
import { textPdf } from './textPdf'

const read = async (bytes: Uint8Array) => (await extractText({ id: 'f1', name: 'notes.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length, pageCount: null, bytes })).pages

describe('textPdf', () => {
  it('writes one page per string, which the server reads back page by page', async () => {
    const pages = await read(textPdf(['Week 1\nCells have a nucleus (mostly).', 'Week 2\nA back\\slash and 6 CO2 + 6 H2O.']))
    expect(pages.map((p) => p.page)).toEqual([1, 2])
    expect(pages[0].text).toContain('Cells have a nucleus (mostly).')
    expect(pages[1].text).toContain('A back\\slash and 6 CO2 + 6 H2O.')
  })

  it('wraps long lines at spaces and keeps every word', async () => {
    const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ')
    const [page] = await read(textPdf([`Title\n${long}`]))
    expect(page.text.replace(/\s+/g, ' ')).toContain('word0 word1')
    expect(page.text).toContain('word39')
  })

  it('replaces characters the standard font cannot show', async () => {
    const [page] = await read(textPdf(['Title\nCO₂ → sugar']))
    expect(page.text).toContain('CO? ? sugar')
  })
})
