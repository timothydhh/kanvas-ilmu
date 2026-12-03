import { describe, expect, it } from 'vitest'
import { CHUNK_MAX, CHUNK_TARGET, chunkPages } from './chunk'

/** A paragraph of `n` sentences, each about 60 characters. */
const paragraph = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `Sentence ${i + 1} of ${tag} explains one small idea in detail.`).join(' ')

describe('chunkPages', () => {
  it('keeps short pages whole, one chunk each, skipping pages without text', () => {
    const chunks = chunkPages([
      { page: 1, text: 'Cells make energy.' },
      { page: 2, text: '  \n ' },
      { page: 3, text: 'Mitochondria hold the enzymes.' },
    ])
    expect(chunks).toEqual([
      { index: 0, page: 1, text: 'Cells make energy.' },
      { index: 1, page: 3, text: 'Mitochondria hold the enzymes.' },
    ])
  })

  it('never puts two pages in one chunk', () => {
    const chunks = chunkPages([
      { page: 1, text: 'a' },
      { page: 2, text: 'b' },
    ])
    expect(chunks.map((c) => [c.page, c.text])).toEqual([
      [1, 'a'],
      [2, 'b'],
    ])
  })

  it('packs paragraphs into chunks of roughly 1,500 to 2,000 characters, split between paragraphs', () => {
    const paragraphs = Array.from({ length: 12 }, (_, i) => paragraph(`paragraph ${i + 1}`, 6))
    const chunks = chunkPages([{ page: 4, text: paragraphs.join('\n\n') }])
    expect(chunks.length).toBeGreaterThan(1)
    for (const c of chunks.slice(0, -1)) {
      expect(c.text.length).toBeGreaterThanOrEqual(CHUNK_TARGET)
      expect(c.text.length).toBeLessThanOrEqual(CHUNK_MAX)
    }
    expect(chunks.every((c) => c.page === 4)).toBe(true)
    expect(chunks.map((c) => c.index)).toEqual(chunks.map((_, i) => i))
    // Every chunk starts and ends on a paragraph boundary, and nothing is lost.
    expect(chunks.map((c) => c.text).join('\n\n')).toBe(paragraphs.join('\n\n'))
  })

  it('splits a paragraph longer than a chunk between sentences', () => {
    const long = paragraph('one long paragraph', 60)
    const chunks = chunkPages([{ page: 1, text: long }])
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every((c) => c.text.length <= CHUNK_MAX && c.text.endsWith('detail.'))).toBe(true)
    expect(chunks.map((c) => c.text).join(' ')).toBe(long)
  })

  it('cuts a single word longer than a chunk without losing characters', () => {
    const url = 'https://example.com/' + 'x'.repeat(4_500)
    const chunks = chunkPages([{ page: 1, text: url }])
    expect(chunks.map((c) => c.text.length)).toEqual([2_000, 2_000, 520])
    expect(chunks.map((c) => c.text).join('')).toBe(url)
  })

  it('never cuts an emoji in half', () => {
    const chunks = chunkPages([{ page: 1, text: 'a' + '\u{1F9EC}'.repeat(10) }], { max: 4, target: 4 })
    expect(chunks.map((c) => c.text).join('')).toBe('a' + '\u{1F9EC}'.repeat(10))
    expect(chunks.every((c) => !/[\uD800-\uDBFF]$/.test(c.text))).toBe(true)
  })

  it('numbers chunks across pages and keeps the page of each', () => {
    const chunks = chunkPages([
      { page: 1, text: paragraph('page 1', 40) },
      { page: 2, text: 'Short page.' },
      { page: null, text: 'No page.' },
    ])
    const pageOne = chunks.filter((c) => c.page === 1)
    expect(pageOne.length).toBeGreaterThan(1)
    expect(chunks.slice(pageOne.length).map((c) => [c.index, c.page, c.text])).toEqual([
      [pageOne.length, 2, 'Short page.'],
      [pageOne.length + 1, null, 'No page.'],
    ])
  })

  it('gives the same chunks for the same input', () => {
    const pages = [
      { page: 1, text: Array.from({ length: 9 }, (_, i) => paragraph(`p${i}`, 5)).join('\n\n') },
      { page: 2, text: paragraph('two', 50) },
    ]
    expect(chunkPages(pages)).toEqual(chunkPages(structuredClone(pages)))
  })
})
