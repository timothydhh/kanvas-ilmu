import { describe, expect, it } from 'vitest'
import { cacheKey, projectsToLoad } from './useBoardIndex'

const p = (id: string, updatedAt = 't1') => ({ id, updatedAt })

describe('projectsToLoad', () => {
  it('is everything when nothing is loaded, and nothing when all are', () => {
    expect(projectsToLoad([p('a'), p('b')], new Set<string>()).map((x) => x.id)).toEqual(['a', 'b'])
    expect(projectsToLoad([p('a'), p('b')], new Set([cacheKey(p('a')), cacheKey(p('b'))]))).toEqual([])
  })
  it('picks up a project that arrives after the first load (the list was still loading when typing started)', () => {
    const loaded = new Set([cacheKey(p('a'))])
    expect(projectsToLoad([p('a'), p('late')], loaded).map((x) => x.id)).toEqual(['late'])
  })
  it('reloads a project that changed since it was cached', () => {
    const loaded = new Set([cacheKey(p('a', 't1'))])
    expect(projectsToLoad([p('a', 't2')], loaded).map((x) => x.id)).toEqual(['a'])
  })
  it('is empty for an empty list (typing before any project has loaded)', () => {
    expect(projectsToLoad([], new Set<string>())).toEqual([])
  })
})
