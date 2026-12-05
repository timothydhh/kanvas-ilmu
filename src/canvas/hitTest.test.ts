import { describe, expect, it } from 'vitest'
import { nodeAtPoint } from './hitTest'
import { NODE_H, NODE_W } from '../theme'

const n = (id: string, x: number, y: number, w = NODE_W, h = NODE_H) => ({ id, x, y, w, h })

describe('nodeAtPoint', () => {
  it('returns the node whose card contains the point', () => {
    expect(nodeAtPoint([n('a', 0, 0)], 10, 10)).toBe('a')
    expect(nodeAtPoint([n('a', 0, 0)], 5000, 5000)).toBeNull()
  })

  it('picks the topmost (last) node when cards overlap', () => {
    // b is drawn after a, so it is on top where they overlap.
    expect(nodeAtPoint([n('a', 0, 0), n('b', 10, 10)], 20, 20)).toBe('b')
  })

  it('finds a node even though a huge box would be hit first in the DOM', () => {
    // The box is not in `nodes`; the geometry ignores it and still finds the node.
    expect(nodeAtPoint([n('inner', 100, 100)], 150, 140)).toBe('inner')
  })

  it('respects explicit node sizes', () => {
    expect(nodeAtPoint([n('big', 0, 0, 400, 300)], 380, 280)).toBe('big')
    expect(nodeAtPoint([n('big', 0, 0, 400, 300)], 420, 280)).toBeNull()
  })

  it('returns null for an empty board', () => {
    expect(nodeAtPoint([], 0, 0)).toBeNull()
  })
})
