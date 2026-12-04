import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import type { AiStreamEvent } from '../../../src/shared/ai'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { checkBatch, type OpBatch } from '../../../src/shared/ops'
import { MATERIAL_MAX_CHARS } from './extract/material'
import { makePdf, makePptx, MIME } from './extract/testFiles'
import { FakeModelAdapter } from './fakeModel'
import { MemoryAiPorts } from './memoryPorts'
import { createAiRoutes, type AiEnv } from './routes'

// generate_map with an uploaded file as input (C1.2). Kept apart from routes.test.ts so the two can change independently.

const OWNER = 'u-owner'

function setup() {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: sampleBoard, version: 2, members: { [OWNER]: 'owner' } })
  const model = new FakeModelAdapter()
  let n = 0
  const app = new Hono<AiEnv>()
  app.use('*', async (c, next) => {
    c.set('user', { id: OWNER })
    await next()
  })
  app.route('/ai', createAiRoutes(ports, { model, newId: (prefix) => `${prefix}-${++n}`, now: () => new Date('2026-12-03T08:00:00Z'), logError: () => {} }))
  return { ports, model, app }
}

async function run(app: Hono<AiEnv>, fileId: string): Promise<AiStreamEvent[]> {
  const res = await app.request('/ai/jobs', {
    method: 'POST',
    body: JSON.stringify({ kind: 'generate_map', boardId: 'b1', baseVersion: 2, input: { kind: 'file', fileId } }),
    headers: { 'Content-Type': 'application/json' },
  })
  expect(res.status).toBe(200)
  return (await res.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as AiStreamEvent)
}

const last = (evs: AiStreamEvent[]) => evs[evs.length - 1]
const warnings = (evs: AiStreamEvent[]) => evs.flatMap((e) => (e.type === 'warning' ? [e.message] : []))
const doneBatch = (evs: AiStreamEvent[]): OpBatch => {
  const end = last(evs)
  if (end.type !== 'done' || !end.batch) throw new Error(`stream ended with ${JSON.stringify(end)}`)
  return end.batch
}

describe('POST /ai/jobs: generate_map from a file', () => {
  it('reads a PDF and gives the model its text with page markers', async () => {
    const { app, ports, model } = setup()
    ports.addFile({ id: 'f-pdf', name: 'cells.pdf', mimeType: MIME.pdf, bytes: makePdf([['Cells', 'Cells make energy.'], [], ['Mitochondria hold the enzymes.']]), readers: [OWNER] })
    const evs = await run(app, 'f-pdf')

    const batch = doneBatch(evs)
    expect(batch).toMatchObject({ boardId: 'b1', state: 'proposed' })
    expect(checkBatch(sampleBoard, batch).ok).toBe(true)
    expect(warnings(evs)).toEqual([])
    expect(model.calls[0].messages[0].content).toBe('Each page starts with a [page N] marker.\nMaterial:\n[page 1]\nCells\nCells make energy.\n\n[page 3]\nMitochondria hold the enzymes.')
    const jobId = evs[0].type === 'job' ? evs[0].jobId : ''
    expect(ports.job(jobId)).toMatchObject({ status: 'done', inputRef: { input: 'file', fileId: 'f-pdf' } })
  })

  it('reads slides with slide markers', async () => {
    const { app, ports, model } = setup()
    ports.addFile({ id: 'f-deck', name: 'deck.pptx', mimeType: MIME.pptx, bytes: makePptx([{ paragraphs: ['Mitosis'] }, { paragraphs: ['Prophase', 'Metaphase'] }]), readers: [OWNER] })
    const evs = await run(app, 'f-deck')
    expect(last(evs).type).toBe('done')
    expect(model.calls[0].messages[0].content).toBe('Each slide starts with a [slide N] marker.\nMaterial:\n[slide 1]\nMitosis\n\n[slide 2]\nProphase\nMetaphase')
  })

  it('sends only the start of a long file, and warns which pages the map covers', async () => {
    const { app, ports, model } = setup()
    const pages = Array.from({ length: 50 }, (_, i) => Array.from({ length: 40 }, (_, line) => `Page ${i + 1} line ${line + 1}: the cell cycle has phases.`))
    ports.addFile({ id: 'f-long', name: 'textbook.pdf', mimeType: MIME.pdf, bytes: makePdf(pages), readers: [OWNER] })
    const evs = await run(app, 'f-long')

    expect(last(evs).type).toBe('done')
    const sent = model.calls[0].messages[0].content
    expect(sent.length).toBeLessThan(MATERIAL_MAX_CHARS + 100)
    const lastPage = Math.max(...[...sent.matchAll(/\[page (\d+)\]/g)].map((m) => Number(m[1])))
    expect(lastPage).toBeGreaterThan(1)
    expect(lastPage).toBeLessThan(50)
    expect(warnings(evs)).toEqual([`textbook.pdf is long, so this map covers pages 1 to ${lastPage} of 50.`])
  })

  it.each([
    ['a damaged image', 'photo.png', MIME.png, new Uint8Array([137, 80, 78, 71]), "photo.png isn't a PNG, JPEG, WebP or GIF image, so it can't be read. Save it as one of those and upload it again."],
    ['an old .ppt deck', 'old.ppt', MIME.ppt, new Uint8Array([208, 207, 17, 224]), 'old.ppt is an old PowerPoint file. Save it as .pptx and upload it again.'],
    ['a scan without a text layer', 'scan.pdf', MIME.pdf, makePdf([[], []]), "No text found in scan.pdf. Scanned pages need text recognition, which isn't available yet."],
  ])('explains why it cannot read %s, without calling the model', async (_label, name, mimeType, bytes, message) => {
    const { app, ports, model } = setup()
    ports.addFile({ id: 'f-x', name, mimeType, bytes, readers: [OWNER] })
    const evs = await run(app, 'f-x')
    expect(last(evs)).toEqual({ type: 'error', code: 'input_unreadable', message, retryable: false })
    expect(model.calls).toHaveLength(0)
  })
})

describe('generate_map on a file that is not ready', () => {
  it('answers 409 conflict, retryable, before the stream starts', async () => {
    const { ports, app } = setup()
    ports.addFile({ id: 'f-busy', name: 'notes.pdf', mimeType: MIME.pdf, bytes: makePdf([['a']]), status: 'processing', readers: [OWNER] })
    const res = await app.request('/ai/jobs', {
      method: 'POST',
      body: JSON.stringify({ kind: 'generate_map', boardId: 'b1', baseVersion: 2, input: { kind: 'file', fileId: 'f-busy' } }),
      headers: { 'Content-Type': 'application/json' },
    })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'conflict', retryable: true })
  })
})
