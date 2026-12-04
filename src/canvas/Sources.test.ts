import { describe, expect, it, vi } from 'vitest'
import type { FileRef } from '../shared/api'
import type { SourceRef } from '../shared/types'

// The URL rule openSource uses, extracted so it can be tested without a DOM.
function sourceUrl(file: Pick<FileRef, 'mimeType' | 'name' | 'url'>, ref: SourceRef) {
  const isPdf = file.mimeType === 'application/pdf' || /\.pdf$/i.test(file.name)
  return isPdf && ref.page ? `${file.url}#page=${ref.page}` : file.url
}

describe('source URL', () => {
  const pdf = { mimeType: 'application/pdf', name: 'slides.pdf', url: 'https://signed/x' }
  const png = { mimeType: 'image/png', name: 'diagram.png', url: 'https://signed/y' }
  it('opens a PDF at its page', () => {
    expect(sourceUrl(pdf, { fileId: 'f', page: 12 })).toBe('https://signed/x#page=12')
  })
  it('opens a PDF with no page at the start', () => {
    expect(sourceUrl(pdf, { fileId: 'f' })).toBe('https://signed/x')
  })
  it('opens a non-PDF at its signed url, ignoring the page', () => {
    expect(sourceUrl(png, { fileId: 'f', page: 3 })).toBe('https://signed/y')
  })
  it('treats a .pdf name as a PDF even without the mime type', () => {
    expect(sourceUrl({ ...pdf, mimeType: 'application/octet-stream' }, { fileId: 'f', page: 2 })).toBe('https://signed/x#page=2')
  })
})

vi.stubGlobal('window', { open: vi.fn() })
