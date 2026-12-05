import { describe, expect, it } from 'vitest'
import { boxDragId, clampBoxMove, clusterIdOf, isBoxDragId, shiftChildren } from './boxDrag'

const WORLD = { w: 3200, h: 2200 }

describe('clampBoxMove', () => {
  it('moves the box freely in open space and reports the full shift', () => {
    const r = clampBoxMove({ x: 100, y: 100, w: 400, h: 300 }, 50, -30, WORLD)
    expect(r).toEqual({ x: 150, y: 70, shiftX: 50, shiftY: -30 })
  })

  it('clamps at the top-left edge (never negative) and shrinks the shift to match', () => {
    const r = clampBoxMove({ x: 10, y: 10, w: 400, h: 300 }, -50, -50, WORLD)
    expect(r.x).toBe(0)
    expect(r.y).toBe(0)
    expect(r.shiftX).toBe(-10) // only moved 10, not 50
    expect(r.shiftY).toBe(-10)
  })

  it('clamps at the bottom-right edge so the whole box stays on the canvas', () => {
    const r = clampBoxMove({ x: 2700, y: 1800, w: 400, h: 300 }, 999, 999, WORLD)
    expect(r.x).toBe(WORLD.w - 400) // 2800
    expect(r.y).toBe(WORLD.h - 300) // 1900
  })

  it('a box wider than the world pins to 0 rather than going off the left', () => {
    const r = clampBoxMove({ x: 5, y: 5, w: 4000, h: 300 }, 100, 0, WORLD)
    expect(r.x).toBe(0)
  })
})

describe('shiftChildren', () => {
  it('moves every child by the box shift', () => {
    const out = shiftChildren([{ id: 'a', x: 120, y: 120 }, { id: 'b', x: 300, y: 200 }], 50, -30)
    expect(out.get('a')).toEqual({ x: 170, y: 90 })
    expect(out.get('b')).toEqual({ x: 350, y: 170 })
  })

  it('an empty box moves no children', () => {
    expect(shiftChildren([], 10, 10).size).toBe(0)
  })
})

describe('box drag id', () => {
  it('round-trips a cluster id through the tag', () => {
    const id = boxDragId('cluster-9')
    expect(isBoxDragId(id)).toBe(true)
    expect(clusterIdOf(id)).toBe('cluster-9')
  })

  it('a plain node id is not a box drag id', () => {
    expect(isBoxDragId('n1')).toBe(false)
  })
})
