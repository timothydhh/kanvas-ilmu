import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import type { AiStreamEvent } from '../../../src/shared/ai'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { checkBatch, type Op, type OpBatch } from '../../../src/shared/ops'
import { MapDraftSchema, type MapDraft } from './draft'
import { makeDocx, makePdf, makePptx, MIME } from './extract/testFiles'
import { FakeModelAdapter, type FakeScript } from './fakeModel'
import { groundDraft, MAX_SOURCES_PER_NODE, sourcesOf } from './ground'
import { MemoryAiPorts } from './memoryPorts'
import { OUTLINE_SYSTEM, outlineSystem } from './prompts'
import { createAiRoutes, type AiEnv } from './routes'

// C1.6: every node of a map made from a file carries `sources`, and only with pages the model was shown.

const OWNER = 'u-owner'

const node = (key: string, pages?: number[]): MapDraft['nodes'][number] => ({ key, title: `Node ${key}`, group: 'g1', ...(pages ? { pages } : {}) })

describe('groundDraft and sourcesOf', () => {
  it('keeps pages the model was shown, once each, in its order', () => {
    const g = groundDraft({ groups: [], nodes: [node('a', [3, 1, 3])], edges: [] }, 'f1', [1, 2, 3])
    expect(sourcesOf(g, 'a')).toEqual([
      { fileId: 'f1', page: 3 },
      { fileId: 'f1', page: 1 },
    ])
  })

  it('drops pages that are out of range, empty or past the cut', () => {
    // Page 2 had no text and page 9 was cut off, so neither was in the material.
    const g = groundDraft({ groups: [], nodes: [node('a', [0, -1, 2, 9, 4])], edges: [] }, 'f1', [1, 3, 4])
    expect(sourcesOf(g, 'a')).toEqual([{ fileId: 'f1', page: 4 }])
  })

  it('falls back to the whole file when no page is valid, so no node is left without a source', () => {
    const g = groundDraft({ groups: [], nodes: [node('a', [7]), node('b'), node('c', [])], edges: [] }, 'f1', [1])
    for (const key of ['a', 'b', 'c', 'not-in-draft']) expect(sourcesOf(g, key)).toEqual([{ fileId: 'f1' }])
  })

  it(`keeps at most ${MAX_SOURCES_PER_NODE} pages per node`, () => {
    const g = groundDraft({ groups: [], nodes: [node('a', [1, 2, 3, 4, 5, 6, 7])], edges: [] }, 'f1', [1, 2, 3, 4, 5, 6, 7])
    expect(sourcesOf(g, 'a').map((s) => s.page)).toEqual([1, 2, 3, 4, 5])
  })

  it('takes the first node when the model repeats a key', () => {
    const g = groundDraft({ groups: [], nodes: [node('a', [1]), node('a', [2])], edges: [] }, 'f1', [1, 2])
    expect(sourcesOf(g, 'a')).toEqual([{ fileId: 'f1', page: 1 }])
  })
})

describe('asking for pages', () => {
  it('sends the description of `pages` to the provider', () => {
    // The SDK drops a description placed on the optional wrapper, so this guards where it sits in the schema.
    expect(JSON.stringify(betaZodOutputFormat(MapDraftSchema))).toContain('Numbers from the [page N] or [slide N] markers')
  })

  it('asks for page numbers only when the material has markers', () => {
    expect(outlineSystem({ topic: 'Cells' })).toBe(OUTLINE_SYSTEM)
    expect(outlineSystem({ text: 'Plain notes' })).toBe(OUTLINE_SYSTEM)
    expect(outlineSystem({ text: '[page 1]\nCells', pages: 'page' })).toMatch(/page numbers .*`pages`.*\[page N\]/)
    expect(outlineSystem({ text: '[slide 1]\nCells', pages: 'slide' })).toMatch(/slide numbers .*`pages`.*\[slide N\]/)
  })
})

// Cites a real page, a made-up one, and nothing, so every case meets placement.
const citingScript: FakeScript = ({ task }) => {
  if (task !== 'outline') throw new Error(`unexpected task ${task}`)
  return {
    groups: [{ key: 'g1', name: 'Cells' }],
    nodes: [
      { key: 'k1', title: 'Cells', group: 'g1', pages: [1] },
      { key: 'k2', title: 'Mitochondria', group: 'g1', pages: [3, 2, 99] },
      { key: 'k3', title: 'Energy', group: 'g1', pages: [42] },
      { key: 'k4', title: 'Enzymes', group: 'g1' },
      { key: 'k5', title: 'cells', group: 'g1', pages: [3] },
    ],
    edges: [{ from: 'k2', to: 'k1', label: 'part of' }],
  }
}

function setup(script?: FakeScript) {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: sampleBoard, version: 2, members: { [OWNER]: 'owner' } })
  const model = new FakeModelAdapter(script ? { script } : {})
  let n = 0
  const app = new Hono<AiEnv>()
  app.use('*', async (c, next) => {
    c.set('user', { id: OWNER })
    await next()
  })
  app.route('/ai', createAiRoutes(ports, { model, newId: (prefix) => `${prefix}-${++n}`, now: () => new Date('2026-12-03T08:00:00Z'), logError: () => {} }))
  return { ports, model, app }
}

async function run(app: Hono<AiEnv>, input: unknown): Promise<OpBatch> {
  const res = await app.request('/ai/jobs', {
    method: 'POST',
    body: JSON.stringify({ kind: 'generate_map', boardId: 'b1', baseVersion: 2, input }),
    headers: { 'Content-Type': 'application/json' },
  })
  const evs = (await res.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as AiStreamEvent)
  const end = evs[evs.length - 1]
  if (end.type !== 'done' || !end.batch) throw new Error(`stream ended with ${JSON.stringify(end)}`)
  return end.batch
}

const addedNodes = (batch: OpBatch) => batch.ops.filter((o): o is Extract<Op, { op: 'add_node' }> => o.op === 'add_node')

describe('POST /ai/jobs: generate_map grounds file-derived nodes', () => {
  it('gives every node from a PDF a source, with only pages that had text in the material', async () => {
    const { app, ports, model } = setup(citingScript)
    // Page 2 is empty, so the material holds pages 1 and 3 only.
    ports.addFile({ id: 'f-pdf', name: 'cells.pdf', mimeType: MIME.pdf, bytes: makePdf([['Cells make energy.'], [], ['Mitochondria hold the enzymes.']]), readers: [OWNER] })
    const batch = await run(app, { kind: 'file', fileId: 'f-pdf' })

    expect(checkBatch(sampleBoard, batch).ok).toBe(true)
    const nodes = addedNodes(batch)
    // k5 repeats k1's title and is merged into it by cleaning.
    expect(nodes.map((n) => [n.title, n.data?.sources])).toEqual([
      ['Cells', [{ fileId: 'f-pdf', page: 1 }]],
      ['Mitochondria', [{ fileId: 'f-pdf', page: 3 }]],
      ['Energy', [{ fileId: 'f-pdf' }]],
      ['Enzymes', [{ fileId: 'f-pdf' }]],
    ])
    expect(model.calls[0].messages[0].content).toContain('[page 3]')
  })

  it('grounds slides by slide number', async () => {
    const { app, ports } = setup(citingScript)
    ports.addFile({ id: 'f-deck', name: 'deck.pptx', mimeType: MIME.pptx, bytes: makePptx([{ paragraphs: ['Cells'] }, { paragraphs: ['Organelles'] }, { paragraphs: ['Mitochondria'] }]), readers: [OWNER] })
    const nodes = addedNodes(await run(app, { kind: 'file', fileId: 'f-deck' }))
    expect(nodes.find((n) => n.title === 'Mitochondria')?.data?.sources).toEqual([
      { fileId: 'f-deck', page: 3 },
      { fileId: 'f-deck', page: 2 },
    ])
  })

  it.each([
    ['a DOCX, which has no pages', 'notes.docx', MIME.docx, makeDocx(['Cells make energy.'])],
    ['a text file', 'notes.txt', 'text/plain', new TextEncoder().encode('Cells make energy.')],
  ])('points every node at the whole file for %s', async (_label, name, mimeType, bytes) => {
    const { app, ports } = setup(citingScript)
    ports.addFile({ id: 'f-doc', name, mimeType, bytes, readers: [OWNER] })
    const batch = await run(app, { kind: 'file', fileId: 'f-doc' })
    expect(checkBatch(sampleBoard, batch).ok).toBe(true)
    const nodes = addedNodes(batch)
    expect(nodes.length).toBeGreaterThan(0)
    for (const n of nodes) expect(n.data?.sources).toEqual([{ fileId: 'f-doc' }])
  })

  it('gives every node a source even when the model cites no pages at all', async () => {
    const { app, ports } = setup()
    ports.addFile({ id: 'f-pdf', name: 'cells.pdf', mimeType: MIME.pdf, bytes: makePdf([['Cells make energy.']]), readers: [OWNER] })
    const nodes = addedNodes(await run(app, { kind: 'file', fileId: 'f-pdf' }))
    expect(nodes).toHaveLength(5)
    for (const n of nodes) expect(n.data?.sources).toEqual([{ fileId: 'f-pdf' }])
  })

  it('adds no sources to maps from a topic or pasted text, even if the model names pages', async () => {
    for (const input of [{ kind: 'topic', topic: 'Cells' }, { kind: 'text', text: '[page 1] Cells make energy.' }]) {
      const { app } = setup(citingScript)
      const nodes = addedNodes(await run(app, input))
      for (const n of nodes) expect(n.data?.sources).toBeUndefined()
    }
  })
})
