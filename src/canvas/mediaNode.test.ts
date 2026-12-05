import { describe, expect, it } from 'vitest'
import { MEDIA_KINDS, mediaKindOf, mediaMeta, placeholderPageUrl, type MediaKind } from './mediaNode'

describe('mediaMeta', () => {
  it('maps image/pdf/pptx to the shared file kind and link to link', () => {
    expect(mediaMeta('image').kind).toBe('file')
    expect(mediaMeta('pdf').kind).toBe('file')
    expect(mediaMeta('pptx').kind).toBe('file')
    expect(mediaMeta('link').kind).toBe('link')
  })

  it('gives every media kind a distinct type label', () => {
    const types = MEDIA_KINDS.map((m) => mediaMeta(m).type)
    expect(new Set(types).size).toBe(types.length)
  })

  it('a slide is wide and a pdf page is tall', () => {
    expect(mediaMeta('pptx').aspect).toBeGreaterThan(1)
    expect(mediaMeta('pdf').aspect).toBeLessThan(1)
  })
})

describe('mediaKindOf', () => {
  it('recognises each media node by its type label (case-insensitive)', () => {
    expect(mediaKindOf({ kind: 'file', type: 'Image' })).toBe('image')
    expect(mediaKindOf({ kind: 'file', type: 'pdf' })).toBe('pdf')
    expect(mediaKindOf({ kind: 'file', type: 'PPTX' })).toBe('pptx')
    expect(mediaKindOf({ kind: 'file', type: 'Slide' })).toBe('pptx')
    expect(mediaKindOf({ kind: 'link', type: 'Link' })).toBe('link')
  })

  it('falls back to the node kind when the type is missing', () => {
    expect(mediaKindOf({ kind: 'link' })).toBe('link')
    expect(mediaKindOf({ kind: 'file' })).toBe('pdf')
  })

  it('returns null for non-media nodes', () => {
    expect(mediaKindOf({ kind: 'concept', type: 'Technique' })).toBeNull()
    expect(mediaKindOf({ kind: 'note' })).toBeNull()
    expect(mediaKindOf({ kind: 'task' })).toBeNull()
  })
})

describe('placeholderPageUrl', () => {
  it('returns an svg data url whose aspect matches the media kind', () => {
    for (const m of MEDIA_KINDS) {
      const { url, aspect } = placeholderPageUrl(m, mediaMeta(m).label)
      expect(url.startsWith('data:image/svg+xml,')).toBe(true)
      // Regression: the `;utf8,` form does NOT render in Safari with percent-encoding.
      expect(url).not.toContain(';utf8,')
      expect(aspect).toBe(mediaMeta(m).aspect)
    }
  })

  it('escapes the label so a stray angle bracket cannot break the svg', () => {
    const { url } = placeholderPageUrl('pdf', 'a <b> & c')
    const decoded = decodeURIComponent(url.replace('data:image/svg+xml,', ''))
    expect(decoded).toContain('a &lt;b&gt; &amp; c')
    expect(decoded).not.toContain('<b>')
  })

  it('draws a photo frame for image and a title bar for pdf/pptx', () => {
    const img = decodeURIComponent(placeholderPageUrl('image', 'x').url.replace('data:image/svg+xml,', ''))
    const pdf = decodeURIComponent(placeholderPageUrl('pdf', 'x').url.replace('data:image/svg+xml,', ''))
    expect(img).toContain('<circle') // the sun in the photo frame
    expect(pdf).toContain('rect') // the page + title bar
  })
})

describe('MEDIA_KINDS', () => {
  it('lists exactly the four manual media kinds', () => {
    const expected: MediaKind[] = ['image', 'pdf', 'pptx', 'link']
    expect(MEDIA_KINDS).toEqual(expected)
  })
})
