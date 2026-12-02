import { describe, expect, it } from 'vitest'
import { boardPath, parseRoute } from './router'

describe('parseRoute', () => {
  it('maps paths to routes', () => {
    expect(parseRoute('/')).toEqual({ name: 'dashboard' })
    expect(parseRoute('/nope')).toEqual({ name: 'dashboard' })
    expect(parseRoute('/board/abc')).toEqual({ name: 'board', boardId: 'abc' })
    expect(parseRoute('/board/abc/')).toEqual({ name: 'board', boardId: 'abc' })
    expect(parseRoute(boardPath('a b/c'))).toEqual({ name: 'board', boardId: 'a b/c' })
  })
})
