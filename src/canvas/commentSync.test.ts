import { describe, expect, it } from 'vitest'
import { recordToComment, recordsByNode } from './commentSync'
import type { NodeCommentRecord } from '../shared/api'

function rec(over: Partial<NodeCommentRecord> = {}): NodeCommentRecord {
  return {
    id: 'c1',
    boardId: 'b1',
    nodeId: 'n1',
    author: { userId: 'u1', displayName: 'Ada' },
    text: 'hello',
    resolved: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

describe('recordToComment', () => {
  it('maps the server record to the local comment shape', () => {
    const c = recordToComment(rec({ parentId: 'p1', resolved: true }))
    expect(c).toEqual({
      id: 'c1',
      author: 'Ada',
      text: 'hello',
      timestamp: '2026-01-01T00:00:00.000Z',
      parentId: 'p1',
      resolved: true,
    })
  })

  it('leaves parentId undefined on a top-level comment', () => {
    expect(recordToComment(rec()).parentId).toBeUndefined()
  })
})

describe('recordsByNode', () => {
  it('groups records by node id, keeping input order', () => {
    const grouped = recordsByNode([
      rec({ id: 'a', nodeId: 'n1', text: 'first' }),
      rec({ id: 'b', nodeId: 'n2', text: 'other' }),
      rec({ id: 'c', nodeId: 'n1', text: 'second' }),
    ])
    expect(Object.keys(grouped).sort()).toEqual(['n1', 'n2'])
    expect(grouped.n1.map((c) => c.text)).toEqual(['first', 'second'])
    expect(grouped.n2.map((c) => c.text)).toEqual(['other'])
  })

  it('returns an empty map for no records', () => {
    expect(recordsByNode([])).toEqual({})
  })
})
