import { describe, expect, it } from 'vitest'
import { clampNodeSize, NODE_MAX, NODE_MIN, resizeFromCorner } from './nodeResize'

describe('clampNodeSize', () => {
  it('keeps a value in range and rounds it', () => {
    expect(clampNodeSize(210.4)).toBe(210)
  })
  it('clamps to the K1 bounds', () => {
    expect(clampNodeSize(10)).toBe(NODE_MIN)
    expect(clampNodeSize(99999)).toBe(NODE_MAX)
  })
})

describe('resizeFromCorner', () => {
  it('grows from the start size by the drag delta', () => {
    expect(resizeFromCorner(210, 92, 40, 20)).toEqual({ w: 250, h: 112 })
  })
  it('never shrinks below the minimum', () => {
    expect(resizeFromCorner(210, 92, -1000, -1000)).toEqual({ w: NODE_MIN, h: NODE_MIN })
  })
  it('never grows past the maximum', () => {
    expect(resizeFromCorner(3900, 3900, 1000, 1000)).toEqual({ w: NODE_MAX, h: NODE_MAX })
  })
})
