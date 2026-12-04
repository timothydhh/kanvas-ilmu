import { describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { AiStreamEvent } from '../../../src/shared/ai'
import type { BoardSnapshot, GraphNode } from '../../../src/shared/types'
import { HttpError } from '../errors'
import { makePdf, MIME } from './extract/testFiles'
import { FakeModelAdapter } from './fakeModel'
import { MemoryAiPorts } from './memoryPorts'
import { keepReadPages, MAX_PASSAGES, nodePassages } from './passages'
import type { ChunksPort, FileChunk } from './ports'
import { createAiRoutes, type AiEnv } from './routes'

// C1.1: expand quotes the student's own material, read from the chunks port.

const OWNER = { id: 'u-owner' }
const bytes = new Uint8Array([1])

const node = (id: string, title: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, clusterId: 'c1', kind: 'concept', title, x: 0, y: 0, ...extra })
const board = (...nodes: GraphNode[]): BoardSnapshot => ({ clusters: [{ id: 'c1', name: 'Cells', theme: 'emerald', x: 0, y: 0, w: 800, h: 600 }], nodes, edges: [] })
const chunk = (index: number, page: number | null, text: string): FileChunk => ({ index, page, text })

const LECTURE = [
  chunk(0, 1, 'Cells are the basic unit of life.'),
  chunk(1, 2, 'Mitochondria make ATP for the cell.'),
  chunk(2, 3, 'Enzymes speed up reactions in the cytoplasm.'),
  chunk(3, 4, 'The mitochondrion has an inner membrane folded into cristae.'),
  chunk(4, 5, 'Photosynthesis happens in chloroplasts.'),
]

async function withLecture() {
  const ports = new MemoryAiPorts()
  ports.addFile({ id: 'f1', name: 'lecture.pdf', mimeType: MIME.pdf, bytes, readers: [OWNER.id] })
  await ports.chunks.replace(OWNER, 'f1', 'extract-1', LECTURE)
  return ports
}

describe('nodePassages', () => {
  it('puts the pages the node cites first, then the passages that share its words', async () => {
    const ports = await withLecture()
    const n = node('n1', 'Mitochondria', { sources: [{ fileId: 'f1', page: 3 }] })
    const passages = await nodePassages(ports.chunks, OWNER, board(n), n)
    // Page 3 is cited; page 2 says "mitochondria", page 4 the close form "mitochondrion"; pages 1 and 5 share nothing.
    expect(passages.map((p) => p.page)).toEqual([3, 2, 4])
    expect(passages[0]).toEqual({ page: 3, text: 'Enzymes speed up reactions in the cytoplasm.' })
  })

  it('counts the highlighted text as much as the title', async () => {
    const ports = await withLecture()
    const n = node('n1', 'Organelles', { sources: [{ fileId: 'f1' }] })
    expect(await nodePassages(ports.chunks, OWNER, board(n), n)).toEqual([])
    expect((await nodePassages(ports.chunks, OWNER, board(n), n, { selection: 'chloroplasts' })).map((p) => p.page)).toEqual([5])
  })

  it(`keeps at most ${MAX_PASSAGES}`, async () => {
    const ports = new MemoryAiPorts()
    ports.addFile({ id: 'f1', name: 'notes.docx', mimeType: 'application/octet-stream', bytes, readers: [OWNER.id] })
    await ports.chunks.replace(OWNER, 'f1', 'extract-1', Array.from({ length: 9 }, (_, i) => chunk(i, null, `Osmosis note ${i}`)))
    const n = node('n1', 'Osmosis', { sources: [{ fileId: 'f1' }] })
    const passages = await nodePassages(ports.chunks, OWNER, board(n), n)
    // A file without pages gives passages without page numbers.
    expect(passages).toEqual(Array.from({ length: MAX_PASSAGES }, (_, i) => ({ text: `Osmosis note ${i}` })))
  })

  it("borrows the box's files for a node that cites none, and only takes passages that share its words", async () => {
    const ports = await withLecture()
    const added = node('n2', 'Enzymes')
    const snapshot = board(node('n1', 'Cells', { sources: [{ fileId: 'f1', page: 1 }] }), added)
    expect(await nodePassages(ports.chunks, OWNER, snapshot, added)).toEqual([{ page: 3, text: 'Enzymes speed up reactions in the cytoplasm.' }])
    // A loose node has no box to borrow from.
    const loose = { ...added, clusterId: null }
    expect(await nodePassages(ports.chunks, OWNER, { ...snapshot, nodes: [snapshot.nodes[0], loose] }, loose)).toEqual([])
  })

  it("adds nothing for a file with no stored text or one the caller can't read, and logs only the unexpected", async () => {
    const ports = await withLecture()
    ports.addFile({ id: 'f-new', name: 'new.pdf', mimeType: MIME.pdf, bytes, readers: [OWNER.id] })
    ports.addFile({ id: 'f-other', name: 'other.pdf', mimeType: MIME.pdf, bytes, readers: ['u-other'] })
    const logError = vi.fn()
    const n = node('n1', 'Mitochondria', { sources: [{ fileId: 'f-new', page: 1 }, { fileId: 'f-other', page: 2 }] })
    expect(await nodePassages(ports.chunks, OWNER, board(n), n, { logError })).toEqual([])
    expect(logError).not.toHaveBeenCalled()

    const broken: ChunksPort = { ...ports.chunks, list: () => Promise.reject(new Error('database down')) }
    const cited = node('n1', 'Mitochondria', { sources: [{ fileId: 'f1', page: 2 }] })
    expect(await nodePassages(broken, OWNER, board(cited), cited, { logError })).toEqual([])
    expect(logError).toHaveBeenCalledWith('reading source passages failed', expect.any(Error))
  })
})

describe('keepReadPages', () => {
  const pages = [{ page: 1, text: 'Cells are the basic unit of life.' }]

  it('stores the pages when nothing is stored, and never replaces what is', async () => {
    const ports = new MemoryAiPorts()
    ports.addFile({ id: 'f1', name: 'lecture.pdf', mimeType: MIME.pdf, bytes, readers: [OWNER.id] })
    await keepReadPages(ports.chunks, OWNER, 'f1', pages)
    expect(await ports.chunks.list(OWNER, 'f1')).toEqual({ extractorVersion: 'extract-1', chunks: [chunk(0, 1, 'Cells are the basic unit of life.')] })

    await keepReadPages(ports.chunks, OWNER, 'f1', [{ page: 1, text: 'Something else' }])
    expect((await ports.chunks.list(OWNER, 'f1'))?.chunks[0].text).toBe('Cells are the basic unit of life.')
  })

  it("doesn't throw, and logs only the unexpected", async () => {
    const ports = new MemoryAiPorts()
    const logError = vi.fn()
    await keepReadPages(ports.chunks, OWNER, 'f-gone', pages, logError)
    expect(logError).not.toHaveBeenCalled()
    const refusing: ChunksPort = { list: async () => null, replace: () => Promise.reject(new HttpError('invalid_input', 'chunk 0 text has a NUL')) }
    await keepReadPages(refusing, OWNER, 'f1', pages, logError)
    expect(logError).toHaveBeenCalledWith('storing source passages failed', expect.any(HttpError))
  })
})

describe('a map made from a file, then expand', () => {
  async function post(app: Hono<AiEnv>, body: Record<string, unknown>): Promise<AiStreamEvent[]> {
    const res = await app.request('/ai/jobs', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
    expect(res.status).toBe(200)
    return (await res.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as AiStreamEvent)
  }

  it('stores the pages the map read, and expand quotes the ones its node cites', async () => {
    const ports = new MemoryAiPorts()
    ports.addFile({
      id: 'f1',
      name: 'lecture.pdf',
      mimeType: MIME.pdf,
      bytes: makePdf([['Cells are the basic unit of life.'], ['Mitochondria make ATP through cellular respiration.']]),
      readers: [OWNER.id],
    })
    ports.addBoard('b1', { snapshot: board(), version: 1, members: { [OWNER.id]: 'owner' } })
    const model = new FakeModelAdapter()
    let n = 0
    const app = new Hono<AiEnv>()
    app.use('*', async (c, next) => {
      c.set('user', OWNER)
      await next()
    })
    app.route('/ai', createAiRoutes(ports, { model, newId: (prefix) => `${prefix}-${++n}`, now: () => new Date('2026-12-04T08:00:00Z'), logError: () => {} }))

    const map = await post(app, { kind: 'generate_map', boardId: 'b1', baseVersion: 1, input: { kind: 'file', fileId: 'f1' } })
    expect(map[map.length - 1].type).toBe('done')
    expect((await ports.chunks.list(OWNER, 'f1'))?.chunks.map((c) => c.page)).toEqual([1, 2])

    // The map's nodes as the student accepted them: one cites page 2.
    const cited = node('n1', 'Energy', { sources: [{ fileId: 'f1', page: 2 }] })
    ports.addBoard('b2', { snapshot: board(cited), version: 1, members: { [OWNER.id]: 'owner' } })
    const expanded = await post(app, { kind: 'expand_node', boardId: 'b2', baseVersion: 1, nodeId: 'n1', mode: 'deeper' })
    expect(expanded[expanded.length - 1].type).toBe('done')
    const message = model.calls[model.calls.length - 1].messages[0].content
    expect(message).toContain('Source passages:\n- p. 2: Mitochondria make ATP through cellular respiration.')
    expect(message).not.toContain('basic unit of life')
  })
})
