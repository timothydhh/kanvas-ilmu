import { describe, expect, it, beforeEach } from 'vitest'
import { isImageUrl, loadNodeImages, MAX_LOCAL_IMAGE_BYTES, saveNodeImages, withinLimit } from './nodeImages'

describe('isImageUrl', () => {
  it('accepts http(s) and data:image', () => {
    expect(isImageUrl('https://example.com/a.png')).toBe(true)
    expect(isImageUrl('http://example.com/a.jpg')).toBe(true)
    expect(isImageUrl('data:image/png;base64,AAA')).toBe(true)
  })
  it('rejects non-urls and non-image data', () => {
    expect(isImageUrl('not a url')).toBe(false)
    expect(isImageUrl('data:text/plain,hi')).toBe(false)
    expect(isImageUrl('')).toBe(false)
  })
})

describe('withinLimit', () => {
  it('passes small images and rejects oversized ones', () => {
    expect(withinLimit('data:image/png;base64,AAAA')).toBe(true)
    expect(withinLimit('x'.repeat(MAX_LOCAL_IMAGE_BYTES + 1))).toBe(false)
  })
})

describe('load / save with a storage stub', () => {
  let store: Record<string, string>
  let storage: Pick<Storage, 'getItem' | 'setItem'>
  beforeEach(() => {
    store = {}
    storage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v } }
  })

  it('round-trips images per board', () => {
    saveNodeImages('b1', { n1: 'data:image/png;base64,AAA' }, storage)
    expect(loadNodeImages('b1', storage)).toEqual({ n1: 'data:image/png;base64,AAA' })
    expect(loadNodeImages('b2', storage)).toEqual({})
  })

  it('drops entries that are not image data URLs', () => {
    store['knot.nodeImages.b'] = JSON.stringify({ ok: 'data:image/png;base64,AAA', bad: 'https://x/y.png', junk: 42 })
    // only the data:image/ entry is kept (external URLs persist via fields.url, not here)
    expect(loadNodeImages('b', storage)).toEqual({ ok: 'data:image/png;base64,AAA' })
  })

  it('returns {} for missing or malformed storage', () => {
    expect(loadNodeImages('none', storage)).toEqual({})
    store['knot.nodeImages.bad'] = 'not json'
    expect(loadNodeImages('bad', storage)).toEqual({})
  })

  it('never throws without storage', () => {
    expect(loadNodeImages('x', undefined)).toEqual({})
    expect(() => saveNodeImages('x', {}, undefined)).not.toThrow()
  })
})
