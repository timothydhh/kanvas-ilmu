import { describe, expect, it } from 'vitest'
import { boardPath, parseRoute } from './router'

describe('parseRoute', () => {
  it('maps paths to routes', () => {
    expect(parseRoute('/')).toEqual({ name: 'dashboard' })
    expect(parseRoute('/nope')).toEqual({ name: 'dashboard' })
    expect(parseRoute('/board/abc')).toEqual({ name: 'board', boardId: 'abc' })
    expect(parseRoute('/board/abc/')).toEqual({ name: 'board', boardId: 'abc' })
    expect(parseRoute('/board/abc?node=n%201')).toEqual({ name: 'board', boardId: 'abc', nodeId: 'n 1' })
    expect(parseRoute(boardPath('b', 'n/1'))).toEqual({ name: 'board', boardId: 'b', nodeId: 'n/1' })
    expect(parseRoute('/board/abc?other=1')).toEqual({ name: 'board', boardId: 'abc' })
    expect(parseRoute('/invite/tok_1')).toEqual({ name: 'invite', token: 'tok_1' })
    expect(parseRoute('/profile')).toEqual({ name: 'profile' })
    expect(parseRoute(boardPath('a b/c'))).toEqual({ name: 'board', boardId: 'a b/c' })
  })
})
