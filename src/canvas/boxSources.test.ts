import { describe, expect, it } from 'vitest'
import { boxSources } from './boxSources'

describe('boxSources', () => {
  const nodes = [
    { clusterId: 'b1', sources: [{ fileId: 'f1', page: 1 }] },
    { clusterId: 'b1', sources: [{ fileId: 'f2', page: 3 }] },
    { clusterId: 'b2', sources: [{ fileId: 'f9' }] },
    { clusterId: 'b1' }, // no sources
    { clusterId: '' },
  ]

  it('combines the sources of every node in the box, in order', () => {
    expect(boxSources(nodes, 'b1')).toEqual([
      { fileId: 'f1', page: 1 },
      { fileId: 'f2', page: 3 },
    ])
  })

  it('ignores nodes in other boxes', () => {
    expect(boxSources(nodes, 'b2')).toEqual([{ fileId: 'f9' }])
  })

  it('returns empty when the box has no grounded nodes', () => {
    expect(boxSources(nodes, 'missing')).toEqual([])
  })
})
