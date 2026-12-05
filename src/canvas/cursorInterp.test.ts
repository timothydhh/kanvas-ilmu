import { describe, expect, it } from 'vitest'
import { atTarget, cursorTransform, easeToward } from './cursorInterp'

describe('easeToward', () => {
  it('moves toward the target without overshooting', () => {
    const next = easeToward({ x: 0, y: 0 }, { x: 100, y: 0 }, 16)
    expect(next.x).toBeGreaterThan(0)
    expect(next.x).toBeLessThan(100)
  })

  it('snaps to the target once within epsilon', () => {
    const next = easeToward({ x: 99.99, y: 50 }, { x: 100, y: 50 }, 16)
    expect(next).toEqual({ x: 100, y: 50 })
  })

  it('is frame-rate independent: a big dt moves further than a small dt', () => {
    const start = { x: 0, y: 0 }
    const target = { x: 100, y: 0 }
    const small = easeToward(start, target, 8)
    const big = easeToward(start, target, 32)
    expect(big.x).toBeGreaterThan(small.x)
  })

  it('jumps straight to the target when halfLife is 0', () => {
    expect(easeToward({ x: 0, y: 0 }, { x: 10, y: 20 }, 16, 0)).toEqual({ x: 10, y: 20 })
  })

  it('converges to the target over many frames', () => {
    let p = { x: 0, y: 0 }
    const target = { x: 300, y: -120 }
    for (let i = 0; i < 60; i++) p = easeToward(p, target, 16)
    expect(p).toEqual(target)
  })
})

describe('atTarget', () => {
  it('is true only when within epsilon', () => {
    expect(atTarget({ x: 10, y: 10 }, { x: 10, y: 10 })).toBe(true)
    expect(atTarget({ x: 10, y: 10 }, { x: 10, y: 50 })).toBe(false)
  })
})

describe('cursorTransform', () => {
  it('builds a translate transform in px', () => {
    expect(cursorTransform({ x: 12, y: -4 })).toBe('translate(12px, -4px)')
  })
})
