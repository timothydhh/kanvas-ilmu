import { describe, expect, it } from 'vitest'
import { sampleBoard } from '../shared/fixtures/sampleBoard'
import { buildDocs, search, snippet, tokens, type IndexedBoard } from './search'

const boards: IndexedBoard[] = [
  { projectId: 'p1', projectName: 'Biology', boardId: 'b1', snapshot: sampleBoard },
  {
    projectId: 'p2', projectName: 'Launch plan', boardId: 'b2',
    snapshot: { clusters: [], edges: [], nodes: [{ id: 'n1', clusterId: null, kind: 'task', title: 'Write the press kit', takeaway: 'Needs the logo and a quote from Ana', x: 0, y: 0 }] },
  },
]
const docs = buildDocs([{ id: 'p1', name: 'Biology' }, { id: 'p2', name: 'Launch plan' }], boards)
const titles = (q: string) => search(docs, q).map((h) => `${h.doc.kind}:${h.doc.title}`)

describe('buildDocs', () => {
  it('has a doc per project (first board) and per node', () => {
    expect(docs.filter((d) => d.kind === 'project').map((d) => [d.title, d.boardId])).toEqual([['Biology', 'b1'], ['Launch plan', 'b2']])
    expect(docs.filter((d) => d.kind === 'node')).toHaveLength(sampleBoard.nodes.length + 1)
  })
  it('skips projects whose board is not loaded yet', () => {
    expect(buildDocs([{ id: 'p9', name: 'Unloaded' }], [])).toEqual([])
  })
})

describe('search', () => {
  it('is case-insensitive and needs every word', () => {
    expect(titles('LAUNCH')).toEqual(['project:Launch plan'])
    expect(titles('press quote')).toEqual(['node:Write the press kit'])
    expect(titles('press banana')).toEqual([])
    expect(search(docs, '   ')).toEqual([])
  })
  it('finds text in the takeaway and points at it', () => {
    const [hit] = search(docs, 'logo')
    expect(hit.doc.title).toBe('Write the press kit')
    expect(hit.where).toBe('body')
    expect(hit.text.slice(hit.start, hit.start + hit.length).toLowerCase()).toBe('logo')
  })
  it('ranks a title prefix over a word start over a substring, and projects over nodes', () => {
    const d = buildDocs([{ id: 'p', name: 'Cell biology' }, { id: 'q', name: 'Cellular notes' }], [
      { projectId: 'p', projectName: 'Cell biology', boardId: 'b', snapshot: { clusters: [], edges: [], nodes: [{ id: 'n', clusterId: null, kind: 'concept', title: 'Cell', x: 0, y: 0 }, { id: 'm', clusterId: null, kind: 'concept', title: 'Excellent', x: 0, y: 0 }] } },
      { projectId: 'q', projectName: 'Cellular notes', boardId: 'c', snapshot: { clusters: [], edges: [], nodes: [] } },
    ])
    expect(search(d, 'cell').map((h) => `${h.doc.kind}:${h.doc.title}`)).toEqual(['project:Cell biology', 'project:Cellular notes', 'node:Cell', 'node:Excellent'])
  })
  it('does not treat regex characters in the query as patterns', () => {
    expect(titles('(press')).toEqual([])
    expect(() => search(docs, '[.*+?^${}()|\\')).not.toThrow()
  })
  it('limits the number of hits', () => {
    expect(search(docs, 'e', 2)).toHaveLength(2)
  })
})

describe('highlight offsets', () => {
  it('points at the match in the original text even where lowercasing changes the length (İ)', () => {
    expect('İ'.toLocaleLowerCase().length).toBeGreaterThan(1) // the premise: a lowercased copy would shift the offsets
    const d = buildDocs([{ id: 'p', name: 'P' }], [{ projectId: 'p', projectName: 'P', boardId: 'b', snapshot: { clusters: [], edges: [], nodes: [{ id: 'n', clusterId: null, kind: 'note', title: 'Trip', takeaway: 'İstanbul İzmir notes', x: 0, y: 0 }] } }])
    const [hit] = search(d, 'notes')
    expect(hit.where).toBe('body') // matched in the takeaway, not the title
    expect(hit.text.slice(hit.start, hit.start + hit.length)).toBe('notes')
  })
})

describe('helpers', () => {
  it('splits the query into lowercase words', () => expect(tokens('  Foo  BAR ')).toEqual(['foo', 'bar']))
  it('cuts a long text around the match', () => {
    const text = 'x'.repeat(100) + 'NEEDLE' + 'y'.repeat(100)
    const s = snippet(text, 100)
    expect(s.text.startsWith('…') && s.text.endsWith('…')).toBe(true)
    expect(s.text.slice(s.start, s.start + 6)).toBe('NEEDLE')
    expect(snippet('short', 1)).toEqual({ text: 'short', start: 1 })
  })
})
