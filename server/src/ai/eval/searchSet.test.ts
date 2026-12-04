import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { formatSearchResult, isSearchSetFile, loadSearchSet, runSearchSet, SearchSetSchema } from './searchSet'

const MESSY = fileURLToPath(new URL('../../../../evals/search/messy.json', import.meta.url))

describe('search sets (U13)', () => {
  it('loads the messy set, tells it apart from find sets, and meets its target', async () => {
    expect(isSearchSetFile(MESSY)).toBe(true)
    expect(isSearchSetFile(fileURLToPath(new URL('../../../../evals/sets/find-queries.json', import.meta.url)))).toBe(false)
    const result = await runSearchSet(loadSearchSet(MESSY))
    expect(result.pass).toBe(true)
    expect(result.cases.some((c) => c.expected === 'web')).toBe(true)
  })

  it('scores a node, a page and the web, and lists the misses', async () => {
    const set = SearchSetSchema.parse({
      name: 'tiny',
      kind: 'search',
      target: 1,
      files: { lec: [{ page: 2, text: 'Kawat nano berperilaku seperti kotak satu dimensi.' }] },
      cites: { f8: [{ file: 'lec', page: 2 }] },
      cases: [
        { id: 'node', board: 'fisika', query: 'heisenberg', expect: { node: 'f7' } },
        { id: 'page', board: 'fisika', query: 'kawat nano', expect: { file: 'lec', page: 2 } },
        { id: 'web', board: 'fisika', query: 'fotosintesis', expect: { web: true } },
        { id: 'wrong', board: 'fisika', query: 'heisenberg', expect: { node: 'f1' } },
      ],
    })
    const result = await runSearchSet(set)
    expect(result.cases.map((c) => [c.id, c.top1, c.got])).toEqual([
      ['node', true, 'node f7'],
      ['page', true, 'lec p2'],
      ['web', true, 'web'],
      ['wrong', false, 'node f7'],
    ])
    expect(result.pass).toBe(false)
    expect(formatSearchResult(result)).toContain('wrong: "heisenberg" expected node f1, got node f7')
  })
})
