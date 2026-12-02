import { describe, expect, it } from 'vitest'
import { nextEnabled, placeMenu } from './contextMenuPlacement'

describe('placeMenu', () => {
  it('opens at the pointer when it fits', () => {
    expect(placeMenu(100, 100, 200, 150, 1280, 800)).toEqual({ left: 100, top: 100 })
  })
  it('flips left and up near the bottom-right corner', () => {
    expect(placeMenu(1200, 760, 200, 150, 1280, 800)).toEqual({ left: 1000, top: 610 })
  })
  it('never leaves the window, even when the menu is bigger than it', () => {
    const p = placeMenu(10, 10, 2000, 2000, 400, 300)
    expect(p.left).toBeGreaterThanOrEqual(8)
    expect(p.top).toBeGreaterThanOrEqual(8)
  })
})

describe('nextEnabled', () => {
  it('skips disabled items and wraps', () => {
    expect(nextEnabled([false, true, false], 0, 1)).toBe(2)
    expect(nextEnabled([false, true, false], 2, 1)).toBe(0)
    expect(nextEnabled([false, true, false], 0, -1)).toBe(2)
  })
  it('starts at the first enabled item and handles all disabled', () => {
    expect(nextEnabled([true, false], -1, 1)).toBe(1)
    expect(nextEnabled([true, true], -1, 1)).toBe(-1)
  })
})
