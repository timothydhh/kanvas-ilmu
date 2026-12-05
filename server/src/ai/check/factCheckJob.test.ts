import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import type { AiJobRequest, AiStreamEvent } from '../../../../src/shared/ai'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import { makePdf, MIME } from '../extract/testFiles'
import { defaultScript, FakeModelAdapter, type FakeScript } from '../fakeModel'
import { MemoryAiPorts } from '../memoryPorts'
import { ModelError } from '../model'
import { createAiRoutes, type AiEnv } from '../routes'

// U14: a map from a file is fact-checked against the pages its nodes cite, on the cheaper checker model.

const OWNER = 'u-owner'

// Three nodes: one the pages back, one they contradict, and one the model marked general knowledge.
const outline: FakeScript = (call) =>
  call.task === 'outline'
    ? {
        boxes: [
          {
            key: 'g1',
            name: 'Cells',
            nodes: [
              { key: 'k1', title: 'Mitochondria', takeaway: 'Mitochondria make ATP.', pages: [1] },
              { key: 'k2', title: 'Ribosomes', takeaway: 'Ribosomes store DNA. WRONG', pages: [3] },
              { key: 'k3', title: 'Cell membrane', takeaway: 'A lipid bilayer.', general: true },
            ],
          },
        ],
      }
    : defaultScript(call)

function setup(checker?: FakeModelAdapter) {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: sampleBoard, version: 2, members: { [OWNER]: 'owner' } })
  ports.addFile({ id: 'f-pdf', name: 'cells.pdf', mimeType: MIME.pdf, bytes: makePdf([['Mitochondria make ATP.'], ['The nucleus holds DNA.'], ['Ribosomes build proteins.']]), readers: [OWNER] })
  const model = new FakeModelAdapter({ script: outline, ...(checker ? { checker } : {}) })
  const errors: string[] = []
  let n = 0
  const app = new Hono<AiEnv>()
  app.use('*', async (c, next) => {
    c.set('user', { id: OWNER })
    await next()
  })
  app.route('/ai', createAiRoutes(ports, { model, newId: (prefix) => `${prefix}-${++n}`, now: () => new Date('2026-12-05T08:00:00Z'), logError: (m) => errors.push(m) }))
  return { app, ports, model, errors }
}

async function run(app: Hono<AiEnv>, input: Extract<AiJobRequest, { kind: 'generate_map' }>['input'] = { kind: 'file', fileId: 'f-pdf' }): Promise<AiStreamEvent[]> {
  const res = await app.request('/ai/jobs', {
    method: 'POST',
    body: JSON.stringify({ kind: 'generate_map', boardId: 'b1', baseVersion: 2, input }),
    headers: { 'Content-Type': 'application/json' },
  })
  expect(res.status).toBe(200)
  return (await res.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as AiStreamEvent)
}

const nodeIdOf = (evs: AiStreamEvent[], title: string) =>
  evs.flatMap((e) => (e.type === 'ops' ? e.ops : [])).flatMap((o) => (o.op === 'add_node' && o.title === title ? [o.id] : []))[0]

describe('fact-check on a map from a file (U14)', () => {
  it('labels each node that cites a page, after the map and before done', async () => {
    const checker = new FakeModelAdapter({ model: 'cheap' })
    const { app, ports, model } = setup(checker)
    const evs = await run(app)

    const types = evs.map((e) => (e.type === 'progress' ? `progress:${e.stage}` : e.type))
    expect(types.slice(-6)).toEqual(['progress:connect', 'progress:validate', 'progress:layout', 'fact_check', 'usage', 'done'])
    const check = evs.find((e) => e.type === 'fact_check')
    expect(check).toEqual({
      type: 'fact_check',
      checks: [
        { target: { nodeId: nodeIdOf(evs, 'Mitochondria') }, verdict: 'supported' },
        { target: { nodeId: nodeIdOf(evs, 'Ribosomes') }, verdict: 'unsupported', note: 'The pages say otherwise.' },
      ],
    })
    // The checker read only the cited pages, and its call is part of the job's usage.
    expect(checker.calls).toHaveLength(1)
    expect(checker.calls[0].messages[0].content).toBe(
      'Pages:\n[page 1]\nMitochondria make ATP.\n\n[page 3]\nRibosomes build proteins.\n\nStatements:\ns1 (page 1): Mitochondria: Mitochondria make ATP.\ns2 (page 3): Ribosomes: Ribosomes store DNA. WRONG',
    )
    const usage = evs.find((e) => e.type === 'usage')
    const jobId = evs[0].type === 'job' ? evs[0].jobId : ''
    expect(ports.job(jobId)).toMatchObject({ status: 'done', result: { tokensIn: usage?.type === 'usage' ? usage.tokensIn : -1 } })
    // The job and its usage name the map's model, not the checker's.
    expect(usage).toMatchObject({ model: model.model })
    expect(ports.job(jobId)?.result).toMatchObject({ model: model.model })
    expect(model.model).not.toBe('cheap')
    // The pages the check reads are no more than the material the map's model read.
    const checkedPages = checker.calls[0].messages[0].content.split('Statements:')[0]
    expect(checkedPages.length).toBeLessThanOrEqual(model.calls[0].messages[0].content.length)
  })

  it('still ends with the map when the check fails, and says no node is marked', async () => {
    const checker = new FakeModelAdapter({
      script: () => {
        throw new ModelError('provider_error', 'busy', true)
      },
    })
    const { app, errors } = setup(checker)
    const evs = await run(app)
    expect(evs.some((e) => e.type === 'fact_check')).toBe(false)
    expect(evs).toContainEqual({ type: 'warning', message: "The fact-check didn't finish, so no node is marked. Each node still cites its pages." })
    expect(evs[evs.length - 1]).toMatchObject({ type: 'done', batch: { state: 'proposed' } })
    expect(errors).toEqual(['fact-check failed'])
  })

  it('runs no check without a checker, or for a map with no file', async () => {
    const plain = await run(setup().app)
    expect(plain.some((e) => e.type === 'fact_check')).toBe(false)

    const checker = new FakeModelAdapter()
    const topic = await run(setup(checker).app, { kind: 'topic', topic: 'Cells' })
    expect(topic[topic.length - 1].type).toBe('done')
    expect(checker.calls).toEqual([])
  })
})
