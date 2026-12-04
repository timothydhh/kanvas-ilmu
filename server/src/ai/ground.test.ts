import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import type { AiStreamEvent } from '../../../src/shared/ai'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { checkBatch, type Op, type OpBatch } from '../../../src/shared/ops'
import { makeDocx, makePdf, makePptx, MIME } from './extract/testFiles'
import { FakeModelAdapter, type FakeScript } from './fakeModel'
import { MAX_SOURCES_PER_NODE, sourcesOf } from './ground'
import { MemoryAiPorts } from './memoryPorts'
import { OUTLINE_SYSTEM, outlineSystem } from './prompts'
import { createAiRoutes, type AiEnv } from './routes'
import { BoxMapSchema } from './stream/boxes'

// C1.6: every node of a map made from a file carries `sources`, and only with pages the model was shown.

const OWNER = 'u-owner'

const shown = (...pages: number[]) => ({ fileId: 'f1', shown: new Set(pages) })

describe('sourcesOf', () => {
  it('keeps pages the model was shown, once each, in its order', () => {
    expect(sourcesOf(shown(1, 2, 3), [3, 1, 3])).toEqual([
      { fileId: 'f1', page: 3, kind: 'file' },
      { fileId: 'f1', page: 1, kind: 'file' },
    ])
  })

  it('drops pages that are out of range, empty or past the cut', () => {
    // Page 2 had no text and page 9 was cut off, so neither was in the material.
    expect(sourcesOf(shown(1, 3, 4), [0, -1, 2, 9, 4])).toEqual([{ fileId: 'f1', page: 4, kind: 'file' }])
  })

  it('falls back to the whole file when no page is valid, so no node is left without a source', () => {
    for (const pages of [[7], undefined, []]) expect(sourcesOf(shown(1), pages)).toEqual([{ fileId: 'f1', kind: 'file' }])
  })

  it(`keeps at most ${MAX_SOURCES_PER_NODE} pages per node`, () => {
    expect(sourcesOf(shown(1, 2, 3, 4, 5, 6, 7), [1, 2, 3, 4, 5, 6, 7]).map((s) => s.page)).toEqual([1, 2, 3, 4, 5])
  })
})

describe('asking for pages', () => {
  it('sends the description of `pages` to the provider', () => {
    // The SDK drops a description placed on the optional wrapper, so this guards where it sits in the schema.
    expect(JSON.stringify(betaZodOutputFormat(BoxMapSchema))).toContain('Numbers from the [page N] or [slide N] markers')
  })

  it('asks for page numbers only when the material has markers', () => {
    expect(outlineSystem({ topic: 'Cells' })).toBe(OUTLINE_SYSTEM)
    expect(outlineSystem({ text: 'Plain notes' })).not.toMatch(/page numbers|\[page N\]/)
    expect(outlineSystem({ text: '[page 1]\nCells', pages: 'page' })).toMatch(/page numbers .*`pages`.*\[page N\]/)
    expect(outlineSystem({ text: '[slide 1]\nCells', pages: 'slide' })).toMatch(/slide numbers .*`pages`.*\[slide N\]/)
  })
})

// Cites a real page, a made-up one, and nothing, so every case meets placement.
const citingScript: FakeScript = ({ task }) => {
  if (task !== 'outline') throw new Error(`unexpected task ${task}`)
  return {
    boxes: [
      {
        key: 'g1',
        name: 'Cells',
        nodes: [
          { key: 'k1', title: 'Cells', pages: [1] },
          { key: 'k2', title: 'Mitochondria', pages: [3, 2, 99], parent: 'k1' },
          { key: 'k3', title: 'Energy', pages: [42] },
          { key: 'k4', title: 'Enzymes' },
          { key: 'k5', title: 'cells', pages: [3] },
        ],
      },
    ],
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
      ['Cells', [{ fileId: 'f-pdf', page: 1, kind: 'file' }]],
      ['Mitochondria', [{ fileId: 'f-pdf', page: 3, kind: 'file' }]],
      ['Energy', [{ fileId: 'f-pdf', kind: 'file' }]],
      ['Enzymes', [{ fileId: 'f-pdf', kind: 'file' }]],
    ])
    expect(model.calls[0].messages[0].content).toContain('[page 3]')
  })

  it('grounds slides by slide number', async () => {
    const { app, ports } = setup(citingScript)
    ports.addFile({ id: 'f-deck', name: 'deck.pptx', mimeType: MIME.pptx, bytes: makePptx([{ paragraphs: ['Cells'] }, { paragraphs: ['Organelles'] }, { paragraphs: ['Mitochondria'] }]), readers: [OWNER] })
    const nodes = addedNodes(await run(app, { kind: 'file', fileId: 'f-deck' }))
    expect(nodes.find((n) => n.title === 'Mitochondria')?.data?.sources).toEqual([
      { fileId: 'f-deck', page: 3, kind: 'file' },
      { fileId: 'f-deck', page: 2, kind: 'file' },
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
    for (const n of nodes) expect(n.data?.sources).toEqual([{ fileId: 'f-doc', kind: 'file' }])
  })

  it('gives every node a source even when the model cites no pages at all', async () => {
    const { app, ports } = setup()
    ports.addFile({ id: 'f-pdf', name: 'cells.pdf', mimeType: MIME.pdf, bytes: makePdf([['Cells make energy.']]), readers: [OWNER] })
    const nodes = addedNodes(await run(app, { kind: 'file', fileId: 'f-pdf' }))
    expect(nodes).toHaveLength(5)
    for (const n of nodes) expect(n.data?.sources).toEqual([{ fileId: 'f-pdf', kind: 'file' }])
  })

  it('adds no sources to maps from a topic or pasted text, even if the model names pages', async () => {
    for (const input of [{ kind: 'topic', topic: 'Cells' }, { kind: 'text', text: '[page 1] Cells make energy.' }]) {
      const { app } = setup(citingScript)
      const nodes = addedNodes(await run(app, input))
      for (const n of nodes) expect(n.data?.sources).toBeUndefined()
    }
  })
})
