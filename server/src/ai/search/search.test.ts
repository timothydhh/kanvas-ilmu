import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import type { SearchResponse } from '../../../../src/shared/ai'
import type { BoardSnapshot, GraphNode } from '../../../../src/shared/types'
import { MIME } from '../extract/testFiles'
import { FakeModelAdapter } from '../fakeModel'
import { MemoryAiPorts } from '../memoryPorts'
import type { FileChunk } from '../ports'
import { createAiRoutes, type AiEnv } from '../routes'
import { around, COVERED, fileHits, scoped, search, type SearchDeps } from './search'
import { wikiHits, wikiLanguage, wikipediaSearch, type WebHit } from './wikipedia'

const node = (id: string, title: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, clusterId: 'c1', kind: 'concept', title, x: 0, y: 0, ...extra })
const board: BoardSnapshot = {
  clusters: [
    { id: 'c1', name: 'Cells', theme: 'emerald', x: 0, y: 0, w: 400, h: 300 },
    { id: 'c2', name: 'Energy', theme: 'indigo', x: 500, y: 0, w: 400, h: 300 },
  ],
  nodes: [
    node('mito', 'Mitochondria', { takeaway: 'The powerhouse: they make ATP.', sources: [{ fileId: 'f1', page: 2, kind: 'file' }] }),
    node('nucleus', 'Nucleus', { takeaway: 'Holds the DNA.', sources: [{ fileId: 'f1', page: 1 }] }),
    node('atp', 'ATP synthase', { clusterId: 'c2', takeaway: 'An enzyme that makes ATP.' }),
    node('krebs', 'Krebs cycle', { clusterId: 'c2' }),
  ],
  edges: [{ id: 'e1', from: 'mito', to: 'atp', label: 'used in' }],
}
const chunk = (index: number, page: number | null, text: string): FileChunk => ({ index, page, text })
const lecture: FileChunk[] = [
  chunk(0, 1, 'The nucleus holds the genetic material of the cell.'),
  chunk(1, 2, 'Mitochondria produce ATP through oxidative phosphorylation.'),
  chunk(2, 3, 'Ribosomes translate messenger RNA into proteins.'),
]
const wiki: WebHit[] = [{ title: 'Ribosome', snippet: 'A macromolecular machine.', url: 'https://en.wikipedia.org/wiki/Ribosome' }]

function deps(over: Partial<SearchDeps> = {}): SearchDeps & { asked: string[]; logged: string[] } {
  const asked: string[] = []
  const logged: string[] = []
  return {
    embedder: null,
    chunksOf: async (fileId) => (fileId === 'f1' ? lecture : []),
    web: async (q) => {
      asked.push(q)
      return wiki
    },
    signal: new AbortController().signal,
    logError: (m) => logged.push(m),
    asked,
    logged,
    ...over,
  }
}

describe('search', () => {
  it('finds board nodes first, and does not ask the web when they cover the query', async () => {
    const d = deps()
    const { results } = await search({ projectId: 'p1', boardId: 'b1', query: 'mitochondria' }, board, d)
    expect(results[0]).toEqual({ nodeId: 'mito', title: 'Mitochondria', snippet: 'The powerhouse: they make ATP.', source: 'board', confidence: 1 })
    expect(results[0].confidence).toBeGreaterThanOrEqual(COVERED)
    expect(results.some((r) => r.source === 'file' && r.page === 2 && r.title === 'Mitochondria')).toBe(true)
    expect(d.asked).toEqual([])
  })

  it('reads the pages of cited files, titled by the node that cites the page', async () => {
    const hits = await fileHits(board, 'ribosomes proteins', async () => lecture)
    expect(hits).toEqual([{ title: 'Page 3', snippet: 'Ribosomes translate messenger RNA into proteins.', source: 'file', fileId: 'f1', page: 3, confidence: 0.9 }])
    expect(await fileHits(board, 'the of', async () => lecture)).toEqual([])
  })

  it('puts a page right after the node that cites it when the node covers the query, and not otherwise', async () => {
    // Both the Mitochondria node and page 2, which it cites, match: the node first.
    const both = await search({ projectId: 'p1', boardId: 'b1', query: 'mitochondria ATP' }, board, deps())
    expect(both.results.slice(0, 2).map((r) => r.nodeId ?? `page ${r.page}`)).toEqual(['mito', 'page 2'])
    // Only the page has every word, and no node covers the query: the page first.
    const page = await search({ projectId: 'p1', boardId: 'b1', query: 'mitochondria oxidative phosphorylation' }, board, deps())
    expect(page.results[0]).toMatchObject({ source: 'file', page: 2, title: 'Mitochondria' })
  })

  it('asks the web when the course material does not cover the query, and puts it last', async () => {
    const d = deps()
    const { results } = await search({ projectId: 'p1', boardId: 'b1', query: 'ribosome structure' }, board, d)
    expect(d.asked).toEqual(['ribosome structure'])
    expect(results[results.length - 1]).toEqual({ title: 'Ribosome', snippet: 'A macromolecular machine.', source: 'web', url: 'https://en.wikipedia.org/wiki/Ribosome', confidence: 0.45 })
    expect(results.filter((r) => r.source !== 'web').every((r) => r.confidence < COVERED)).toBe(true)
  })

  it('goes on without the web when it fails, and stops when the client leaves', async () => {
    const failing = deps({ web: async () => Promise.reject(new Error('timeout')) })
    expect((await search({ projectId: 'p1', query: 'photosynthesis' }, null, failing)).results).toEqual([])
    expect(failing.logged).toEqual(['search: the web lookup failed'])

    const ctrl = new AbortController()
    const leaving = deps({ signal: ctrl.signal, web: async () => (ctrl.abort(), Promise.reject(new Error('aborted'))) })
    await expect(search({ projectId: 'p1', query: 'photosynthesis' }, null, leaving)).rejects.toThrow('aborted')
  })

  it('searches only the box or the node and its links in the scope', async () => {
    expect(scoped(board, { clusterId: 'c2' }).nodes.map((n) => n.id)).toEqual(['atp', 'krebs'])
    expect(scoped(board, { nodeId: 'mito' }).nodes.map((n) => n.id)).toEqual(['mito', 'atp'])
    expect(scoped(board, { nodeId: 'gone' }).nodes).toEqual([])
    const { results } = await search({ projectId: 'p1', boardId: 'b1', query: 'ATP', scope: { clusterId: 'c2' } }, board, deps())
    expect(results.filter((r) => r.source === 'board').map((r) => r.nodeId)).toEqual(['atp'])
  })
})

describe('around', () => {
  it('keeps short text whole, and cuts long text at spaces around the first word found', () => {
    expect(around('  short   text ', ['text'])).toBe('short text')
    const long = `${'lorem ipsum '.repeat(40)}the krebs cycle runs in the matrix ${'dolor sit '.repeat(40)}`
    const s = around(long, ['krebs'])
    expect(s.startsWith('…')).toBe(true)
    expect(s.endsWith('…')).toBe(true)
    expect(s).toContain('krebs cycle runs in the matrix')
    expect(s.length).toBeLessThanOrEqual(242)
  })
})

describe('Wikipedia', () => {
  it('asks the Indonesian Wikipedia for a query in Indonesian', () => {
    expect(wikiLanguage('apa itu fotosintesis')).toBe('id')
    expect(wikiLanguage('photosynthesis light reactions')).toBe('en')
  })

  it('reads the search answer as plain text with page links', () => {
    const body = {
      pages: [
        { key: 'Krebs_cycle', title: 'Krebs cycle', excerpt: 'The <span class="searchmatch">Krebs</span> cycle &amp; the &quot;TCA&quot; cycle', description: 'Series of reactions' },
        { key: 7, title: 'bad' },
        { key: 'AC/DC', title: 'AC/DC', excerpt: '' },
      ],
    }
    expect(wikiHits(body, 'en')).toEqual([
      { title: 'Krebs cycle', snippet: 'Series of reactions. The Krebs cycle & the "TCA" cycle', url: 'https://en.wikipedia.org/wiki/Krebs_cycle' },
      { title: 'AC/DC', snippet: '', url: 'https://en.wikipedia.org/wiki/AC%2FDC' },
    ])
    expect(wikiHits('nope', 'en')).toEqual([])
  })

  it('sends only the query, with a product user agent, and fails on an error status', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const ok = wikipediaSearch((async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ pages: [{ key: 'Sel', title: 'Sel', excerpt: 'Unit terkecil' }] }), { status: 200 })
    }) as typeof fetch)
    expect(await ok('apa itu sel', new AbortController().signal)).toEqual([{ title: 'Sel', snippet: 'Unit terkecil', url: 'https://id.wikipedia.org/wiki/Sel' }])
    expect(calls[0].url).toBe('https://id.wikipedia.org/w/rest.php/v1/search/page?q=apa%20itu%20sel&limit=3')
    expect(new Headers(calls[0].init?.headers).get('User-Agent')).toBe('KNOT/0.1 (study app; server-side search)')

    const down = wikipediaSearch((async () => new Response('busy', { status: 503 })) as typeof fetch)
    await expect(down('cells', new AbortController().signal)).rejects.toThrow('503')
  })
})

describe('POST /ai/search', () => {
  const OWNER = { id: 'u-owner' }

  async function call(body: unknown, user = OWNER.id) {
    const ports = new MemoryAiPorts()
    ports.addBoard('b1', { snapshot: board, version: 1, members: { [OWNER.id]: 'owner', 'u-viewer': 'viewer' } })
    ports.addFile({ id: 'f1', name: 'lecture.pdf', mimeType: MIME.pdf, bytes: new Uint8Array(), readers: [OWNER.id, 'u-viewer'] })
    await ports.chunks.replace(OWNER, 'f1', 'extract-1', lecture)
    const asked: string[] = []
    const app = new Hono<AiEnv>()
    app.use('*', async (c, next) => {
      c.set('user', { id: user })
      await next()
    })
    const webSearch = async (q: string) => (asked.push(q), wiki)
    app.route('/ai', createAiRoutes(ports, { model: new FakeModelAdapter(), embeddings: null, webSearch, logError: () => {} }))
    const res = await app.request('/ai/search', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
    return { res, asked }
  }

  it('answers a viewer from the files the board cites, without the web when they cover the query', async () => {
    const { res, asked } = await call({ projectId: 'p1', boardId: 'b1', query: 'ribosomes' }, 'u-viewer')
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const body = (await res.json()) as SearchResponse
    expect(body.results.map((r) => r.source)).toEqual(['file'])
    expect(body.results[0]).toMatchObject({ fileId: 'f1', page: 3, confidence: 0.9 })
    expect(asked).toEqual([])
  })

  it('looks only on the web without a board', async () => {
    const { res, asked } = await call({ projectId: 'p1', query: 'photosynthesis' })
    expect(((await res.json()) as SearchResponse).results.map((r) => r.source)).toEqual(['web'])
    expect(asked).toEqual(['photosynthesis'])
  })

  it('refuses a bad request and a board the caller cannot read', async () => {
    expect((await call({ projectId: 'p1', query: '   ' })).res.status).toBe(400)
    expect((await call({ projectId: 'p1', query: 'x'.repeat(501) })).res.status).toBe(400)
    expect((await call({ projectId: 'p1', query: 'cells', scope: { clusterId: 'c1', nodeId: 'n1' } })).res.status).toBe(400)
    expect((await call({ projectId: 'p1', boardId: 'b1', query: 'cells' }, 'u-stranger')).res.status).toBe(404)
  })
})
