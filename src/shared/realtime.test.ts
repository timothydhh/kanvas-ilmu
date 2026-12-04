import { describe, expect, it } from 'vitest'
import { boardTopic, colorFor, isCursorUpdate, isRemoteOps, PRESENCE_COLORS } from './realtime'

describe('live channel contract (K6)', () => {
  it('names the topic after the board', () => {
    expect(boardTopic('abc')).toBe('board:abc')
  })

  it('gives each user one stable colour from the palette', () => {
    expect(colorFor('user-1')).toBe(colorFor('user-1'))
    expect(PRESENCE_COLORS).toContain(colorFor('user-2'))
    const spread = new Set(Array.from({ length: 50 }, (_, i) => colorFor(`u${i}`)))
    expect(spread.size).toBeGreaterThan(4)
  })

  it('checks incoming payload shapes', () => {
    expect(isRemoteOps({ version: 3, batch: { batchId: 'b', ops: [] } })).toBe(true)
    expect(isRemoteOps({ version: '3', batch: { batchId: 'b', ops: [] } })).toBe(false)
    expect(isRemoteOps({ version: 3, batch: { ops: [] } })).toBe(false)
    expect(isCursorUpdate({ userId: 'u', pos: { x: 1, y: 2 } })).toBe(true)
    expect(isCursorUpdate({ userId: 'u', pos: null })).toBe(true)
    expect(isCursorUpdate({ userId: 'u', pos: { x: Infinity, y: 2 } })).toBe(false)
  })
})
