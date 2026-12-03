import { describe, expect, it } from 'vitest'
import { cssTransform, expandedSize, flipTransform, isEditableTarget } from './expandMath'

describe('flipTransform', () => {
  it('maps the expanded rect back onto the origin rect', () => {
    const from = { x: 100, y: 200, width: 210, height: 92 }
    const to = { x: 160, y: 40, width: 960, height: 700 }
    const t = flipTransform(from, to)
    // With transform-origin 0 0: point (to.x, to.y) lands on (from.x, from.y), and the far corner too.
    expect(to.x + t.x).toBe(from.x)
    expect(to.y + t.y).toBe(from.y)
    expect(to.x + t.x + to.width * t.sx).toBeCloseTo(from.x + from.width)
    expect(to.y + t.y + to.height * t.sy).toBeCloseTo(from.y + from.height)
  })
  it('is the identity when from equals to, and survives a zero-size target', () => {
    const r = { x: 5, y: 6, width: 100, height: 50 }
    expect(flipTransform(r, r)).toEqual({ x: 0, y: 0, sx: 1, sy: 1 })
    expect(flipTransform(r, { x: 0, y: 0, width: 0, height: 0 })).toMatchObject({ sx: 1, sy: 1 })
  })
  it('formats a CSS transform', () => {
    expect(cssTransform({ x: 1, y: 2, sx: 0.5, sy: 0.25 })).toBe('translate(1px, 2px) scale(0.5, 0.25)')
  })
})

describe('expandedSize', () => {
  it('is big but never edge to edge, and capped on large screens', () => {
    expect(expandedSize(1280, 800)).toEqual({ width: 960, height: 672 })
    expect(expandedSize(400, 600)).toEqual({ width: 368, height: 504 })
    expect(expandedSize(3000, 2000)).toEqual({ width: 960, height: 760 })
  })
})

describe('isEditableTarget', () => {
  it('is true where the user types', () => {
    expect(isEditableTarget({ tagName: 'INPUT' })).toBe(true)
    expect(isEditableTarget({ tagName: 'TEXTAREA' })).toBe(true)
    expect(isEditableTarget({ tagName: 'SELECT' })).toBe(true)
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true)
  })
  it('is false elsewhere, and for nothing', () => {
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: false })).toBe(false)
    expect(isEditableTarget({ tagName: 'BUTTON' })).toBe(false)
    expect(isEditableTarget(null)).toBe(false)
    expect(isEditableTarget(undefined)).toBe(false)
  })
})
