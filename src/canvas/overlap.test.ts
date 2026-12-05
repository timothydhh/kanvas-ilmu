import { describe, expect, it } from 'vitest'
import { hasOverlaps, overlaps, resolveOverlaps, OVERLAP_GAP } from './overlap'
import { NODE_H, NODE_W } from '../theme'

const node = (id: string, x: number, y: number, w = NODE_W, h = NODE_H) => ({ id, x, y, w, h })

describe('overlaps', () => {
  it('detects an intersection and a clear gap', () => {
    expect(overlaps(node('a', 0, 0), node('b', 50, 0))).toBe(true)
    expect(overlaps(node('a', 0, 0), node('b', 1000, 1000))).toBe(false)
  })
  it('counts the gap as overlap', () => {
    // b is just past a's right edge but within the gap.
    expect(overlaps(node('a', 0, 0), node('b', NODE_W + 5, 0), OVERLAP_GAP)).toBe(true)
    expect(overlaps(node('a', 0, 0), node('b', NODE_W + OVERLAP_GAP + 5, 0), OVERLAP_GAP)).toBe(false)
  })
})

describe('resolveOverlaps', () => {
  it('leaves a non-overlapping layout untouched', () => {
    const out = resolveOverlaps([node('a', 0, 0), node('b', 1000, 1000)])
    expect(out.size).toBe(0)
  })

  it('separates two stacked cards until they no longer overlap', () => {
    const nodes = [node('a', 0, 0), node('b', 10, 10)]
    const out = resolveOverlaps(nodes)
    const resolved = nodes.map((n) => ({ ...n, ...(out.get(n.id) ?? {}) }))
    expect(overlaps(resolved[0], resolved[1], OVERLAP_GAP)).toBe(false)
  })

  it('keeps a fixed node in place and moves the other', () => {
    const nodes = [node('a', 0, 0), node('b', 20, 0)]
    const out = resolveOverlaps(nodes, { fixed: new Set(['a']) })
    expect(out.has('a')).toBe(false) // a never moved
    expect(out.has('b')).toBe(true)
  })

  it('resolves a cluster of three overlapping cards', () => {
    const nodes = [node('a', 0, 0), node('b', 20, 20), node('c', 40, 40)]
    const out = resolveOverlaps(nodes)
    const resolved = nodes.map((n) => ({ ...n, ...(out.get(n.id) ?? {}) }))
    for (let i = 0; i < resolved.length; i++)
      for (let j = i + 1; j < resolved.length; j++) expect(overlaps(resolved[i], resolved[j], OVERLAP_GAP)).toBe(false)
  })

  it('respects explicit sizes (a tall card pushes further)', () => {
    const nodes = [node('a', 0, 0, 200, 400), node('b', 0, 20, 200, 100)]
    const out = resolveOverlaps(nodes, { fixed: new Set(['a']) })
    const b = { ...nodes[1], ...out.get('b')! }
    expect(overlaps(nodes[0], b, OVERLAP_GAP)).toBe(false)
  })
})

describe('hasOverlaps', () => {
  it('is true when two cards touch and false when spread out', () => {
    expect(hasOverlaps([node('a', 0, 0), node('b', 10, 0)])).toBe(true)
    expect(hasOverlaps([node('a', 0, 0), node('b', 2000, 0)])).toBe(false)
  })
})
