import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import type { AiJobRequest, AiStreamEvent } from '../../../../src/shared/ai'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import { checkBatch, type OpBatch } from '../../../../src/shared/ops'
import { MIME } from '../extract/testFiles'
import { FakeModelAdapter } from '../fakeModel'
import { MemoryAiPorts } from '../memoryPorts'
import { createAiRoutes, type AiEnv } from '../routes'
import { prepareJob, streamJob } from '../runJob'
import { MAX_IMAGE_BYTES } from './image'
import { READ_IMAGE_TASK } from './read'
import { jpeg, png } from './testImages'

// generate_map from a screenshot or photo (C2.4, LX11): one vision call reads it, then the map is made from its text.

const OWNER = 'u-owner'

function setup(model = new FakeModelAdapter()) {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: sampleBoard, version: 2, members: { [OWNER]: 'owner' } })
  ports.addFile({ id: 'f-quiz', name: 'quiz.png', mimeType: MIME.png, bytes: png(1280, 720), readers: [OWNER] })
  let n = 0
  const app = new Hono<AiEnv>()
  app.use('*', async (c, next) => {
    c.set('user', { id: OWNER })
    await next()
  })
  app.route('/ai', createAiRoutes(ports, { model, newId: (prefix) => `${prefix}-${++n}`, now: () => new Date('2026-12-04T08:00:00Z'), logError: () => {} }))
  return { ports, model, app }
}

const request = (fileId = 'f-quiz'): AiJobRequest => ({ kind: 'generate_map', boardId: 'b1', baseVersion: 2, input: { kind: 'file', fileId } })

async function run(app: Hono<AiEnv>, fileId?: string): Promise<AiStreamEvent[]> {
  const res = await app.request('/ai/jobs', { method: 'POST', body: JSON.stringify(request(fileId)), headers: { 'Content-Type': 'application/json' } })
  expect(res.status).toBe(200)
  return (await res.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as AiStreamEvent)
}

const last = (evs: AiStreamEvent[]) => evs[evs.length - 1]
const ofType = <T extends AiStreamEvent['type']>(evs: AiStreamEvent[], type: T) => evs.filter((e): e is Extract<AiStreamEvent, { type: T }> => e.type === type)
const jobIdOf = (evs: AiStreamEvent[]) => (evs[0].type === 'job' ? evs[0].jobId : '')

describe('POST /ai/jobs: generate_map from an image', () => {
  it('reads the PNG with one vision call, outlines its text, and grounds every node in the whole image', async () => {
    const { app, ports, model } = setup()
    const evs = await run(app)

    const end = last(evs)
    if (end.type !== 'done' || !end.batch) throw new Error(`stream ended with ${JSON.stringify(end)}`)
    const batch: OpBatch = end.batch
    expect(checkBatch(sampleBoard, batch).ok).toBe(true)

    expect(model.calls.map((c) => c.task)).toEqual([READ_IMAGE_TASK, 'outline'])
    expect(model.calls[0].messages[0].images).toEqual([{ mediaType: 'image/png', data: Buffer.from(png(1280, 720)).toString('base64') }])
    // The outline gets the reading as plain material: no image, no page markers.
    expect(model.calls[1].messages).toEqual([{ role: 'user', content: 'Material:\nQuiz read from an image (image/png)\n1. What do mitochondria make?\nA. Energy\nB. Proteins' }])

    const nodes = batch.ops.flatMap((o) => (o.op === 'add_node' ? [o] : []))
    expect(nodes.length).toBeGreaterThan(0)
    for (const node of nodes) expect(node.data?.sources).toEqual([{ fileId: 'f-quiz', kind: 'file' }])
    expect(ofType(evs, 'warning').map((w) => w.message)).toEqual(['This map comes from the text the AI read in quiz.png. Reading an image can miss or misread words, so check the map against the picture.'])
    expect(ports.job(jobIdOf(evs))).toMatchObject({ status: 'done', inputRef: { input: 'file', fileId: 'f-quiz', fileHash: expect.any(String) } })
  })

  it('charges the read call with the outline call', async () => {
    const { app, ports } = setup()
    const evs = await run(app)
    const [usage] = ofType(evs, 'usage')
    // Only the read call carries the image, which the fake counts as 1,600 tokens on top of the text.
    expect(usage.tokensIn).toBeGreaterThan(1_600)
    expect(ports.job(jobIdOf(evs))).toMatchObject({ result: { tokensIn: usage.tokensIn, tokensOut: usage.tokensOut } })
  })

  it('reads the image again on every run instead of serving a cached outline', async () => {
    const { app, model } = setup()
    await run(app)
    await run(app)
    expect(model.calls.map((c) => c.task)).toEqual([READ_IMAGE_TASK, 'outline', READ_IMAGE_TASK, 'outline'])
  })

  it('still charges the read when the image has no text, then stops with input_unreadable', async () => {
    const { app, ports, model } = setup(new FakeModelAdapter({ script: ({ task }) => (task === READ_IMAGE_TASK ? { text: '' } : {}) }))
    const evs = await run(app)
    expect(last(evs)).toEqual({ type: 'error', code: 'input_unreadable', message: 'No text found in quiz.png.', retryable: false })
    expect(ofType(evs, 'usage')[0].tokensIn).toBeGreaterThan(1_600)
    expect(ports.job(jobIdOf(evs))).toMatchObject({ status: 'error', result: { errorCode: 'input_unreadable', tokensIn: expect.any(Number) } })
    expect(model.calls.map((c) => c.task)).toEqual([READ_IMAGE_TASK])
  })

  it('refuses, with no model call, when the routed model has no vision', async () => {
    const { app, model } = setup(new FakeModelAdapter({ vision: false, model: 'text-only-1' }))
    const evs = await run(app)
    expect(last(evs)).toEqual({
      type: 'error',
      code: 'input_unreadable',
      message: "Reading quiz.png needs an AI model that can see images, and text-only-1 can't. Choose another model, or paste the text instead.",
      retryable: false,
    })
    expect(model.calls).toHaveLength(0)
  })

  it('refuses an image over the limits, with no model call', async () => {
    const { app, ports, model } = setup()
    ports.addFile({ id: 'f-big', name: 'scan.jpg', mimeType: 'image/jpeg', bytes: jpeg(9000, 6000), readers: [OWNER] })
    ports.addFile({ id: 'f-heavy', name: 'screen.png', mimeType: MIME.png, bytes: png(3840, 2160, MAX_IMAGE_BYTES), readers: [OWNER] })
    expect(last(await run(app, 'f-big'))).toEqual({
      type: 'error',
      code: 'input_unreadable',
      message: 'scan.jpg is too large to read (9000 x 6000 pixels). Images up to 8000 pixels on each side work: crop it or scale it down.',
      retryable: false,
    })
    expect(last(await run(app, 'f-heavy'))).toMatchObject({ type: 'error', code: 'input_unreadable', message: expect.stringMatching(/^screen\.png is too large to read \(7\.5 MB\)/) })
    expect(model.calls).toHaveLength(0)
  })
})

describe('streamJob: cancelling while an image is read', () => {
  it('stops with cancelled and never outlines', async () => {
    const { ports, model } = setup(new FakeModelAdapter({ delayMs: 50 }))
    const controller = new AbortController()
    const job = await prepareJob({ id: OWNER }, request(), ports)
    const evs: AiStreamEvent[] = []
    for await (const e of streamJob(job, controller.signal, { ports, model, logError: () => {} })) {
      evs.push(e)
      if (e.type === 'job') setTimeout(() => controller.abort(), 10)
    }
    expect(last(evs)).toEqual({ type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false })
    expect(model.calls.map((c) => c.task)).toEqual([READ_IMAGE_TASK])
    expect(ports.job(jobIdOf(evs))).toMatchObject({ status: 'cancelled' })
  })
})
