import { describe, expect, it } from 'vitest'
import type { NodeComment } from '../types'
import { mentionsIn, openThreads, threadComments, tokenizeMentions } from './comments'

const c = (id: string, text: string, extra: Partial<NodeComment> = {}): NodeComment => ({ id, author: 'Ada', text, ...extra })

describe('threadComments', () => {
  it('groups replies under their root', () => {
    const threads = threadComments([c('1', 'root'), c('2', 'reply', { parentId: '1' }), c('3', 'another root')])
    expect(threads).toHaveLength(2)
    expect(threads[0].root.id).toBe('1')
    expect(threads[0].replies.map((r) => r.id)).toEqual(['2'])
    expect(threads[1].root.id).toBe('3')
  })
  it('treats a reply to a missing parent as top-level (loses nothing)', () => {
    const threads = threadComments([c('2', 'orphan', { parentId: 'gone' })])
    expect(threads).toHaveLength(1)
    expect(threads[0].root.id).toBe('2')
  })
  it('handles comments with no ids as separate top-level entries', () => {
    const threads = threadComments([{ author: 'A', text: 'x' }, { author: 'B', text: 'y' }])
    expect(threads).toHaveLength(2)
  })
})

describe('openThreads', () => {
  it('drops threads whose root is resolved', () => {
    const threads = threadComments([c('1', 'done', { resolved: true }), c('2', 'open')])
    expect(openThreads(threads).map((t) => t.root.id)).toEqual(['2'])
  })
})

describe('mentionsIn', () => {
  it('extracts handles, lower-cased and de-duplicated', () => {
    expect(mentionsIn('hey @Nick and @nathan, also @Nick')).toEqual(['nick', 'nathan'])
  })
  it('returns nothing when there are no mentions', () => {
    expect(mentionsIn('plain comment')).toEqual([])
  })
})

describe('tokenizeMentions', () => {
  it('splits text and mention tokens in order', () => {
    expect(tokenizeMentions('hi @ada see this')).toEqual([
      { kind: 'text', value: 'hi ' },
      { kind: 'mention', value: 'ada' },
      { kind: 'text', value: ' see this' },
    ])
  })
})
