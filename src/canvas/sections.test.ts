import { describe, expect, it, beforeEach } from 'vitest'
import { isDrawnSection, loadSections, MIN_SECTION_SIZE, newSectionId, normalizeRect, saveSections, sectionBounds, type Section } from './sections'

describe('normalizeRect', () => {
  it('keeps a top-left → bottom-right drag', () => {
    expect(normalizeRect({ x: 10, y: 20 }, { x: 110, y: 220 })).toEqual({ x: 10, y: 20, w: 100, h: 200 })
  })
  it('flips a bottom-right → top-left drag so w/h stay positive', () => {
    expect(normalizeRect({ x: 110, y: 220 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, w: 100, h: 200 })
  })
})

describe('isDrawnSection', () => {
  it('rejects a tiny accidental drag', () => {
    expect(isDrawnSection({ w: 10, h: 300 })).toBe(false)
    expect(isDrawnSection({ w: 300, h: 10 })).toBe(false)
  })
  it('accepts a drag at least the minimum on both sides', () => {
    expect(isDrawnSection({ w: MIN_SECTION_SIZE, h: MIN_SECTION_SIZE })).toBe(true)
  })
})

describe('newSectionId', () => {
  it('is unique and prefixed', () => {
    const a = newSectionId()
    const b = newSectionId()
    expect(a).not.toBe(b)
    expect(a.startsWith('sec-')).toBe(true)
  })
})

describe('sectionBounds', () => {
  it('is the section rectangle', () => {
    const s: Section = { id: 's', name: 'Intro', x: 5, y: 6, w: 100, h: 80 }
    expect(sectionBounds(s)).toEqual({ x: 5, y: 6, w: 100, h: 80 })
  })
})

describe('load / save with a storage stub', () => {
  let store: Record<string, string>
  let storage: Pick<Storage, 'getItem' | 'setItem'>
  beforeEach(() => {
    store = {}
    storage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v } }
  })

  it('round-trips sections per board', () => {
    const secs: Section[] = [{ id: 's1', name: 'A', x: 0, y: 0, w: 100, h: 100 }]
    saveSections('board-1', secs, storage)
    expect(loadSections('board-1', storage)).toEqual(secs)
    // a different board is independent
    expect(loadSections('board-2', storage)).toEqual([])
  })

  it('returns [] for missing, non-array or malformed data', () => {
    expect(loadSections('none', storage)).toEqual([])
    store['knot.sections.bad'] = '{"not":"an array"}'
    expect(loadSections('bad', storage)).toEqual([])
    store['knot.sections.junk'] = 'not json'
    expect(loadSections('junk', storage)).toEqual([])
  })

  it('drops entries missing required fields', () => {
    store['knot.sections.mix'] = JSON.stringify([
      { id: 's1', name: 'ok', x: 0, y: 0, w: 10, h: 10 },
      { id: 's2', name: 'bad' }, // missing geometry
    ])
    expect(loadSections('mix', storage)).toEqual([{ id: 's1', name: 'ok', x: 0, y: 0, w: 10, h: 10 }])
  })

  it('never throws when storage is unavailable', () => {
    expect(loadSections('x', undefined)).toEqual([])
    expect(() => saveSections('x', [], undefined)).not.toThrow()
  })
})
