import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import type { AiJobOutcome } from '../../../src/shared/ai'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { FakeModelAdapter } from './fakeModel'
import { MemoryAiPorts } from './memoryPorts'
import { createAiRoutes, type AiEnv } from './routes'

// C1.9: POST /ai/jobs/:jobId/outcome, where the real client's `ai.reportOutcome` (#80) posts.

const OWNER = 'u-owner'
const STRANGER = 'u-stranger'
const outcome: AiJobOutcome = { decision: 'accepted_partial', proposedNodes: 5, acceptedNodes: 3, editedNodes: 1 }

async function setup() {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: sampleBoard, version: 2, members: { [OWNER]: 'owner', [STRANGER]: 'editor' } })
  const app = new Hono<AiEnv>()
  app.use('*', async (c, next) => {
    c.set('user', { id: c.req.header('x-test-user') ?? OWNER })
    await next()
  })
  app.route('/ai', createAiRoutes(ports, { model: new FakeModelAdapter(), logError: () => {} }))
  const res = await app.request('/ai/jobs', {
    method: 'POST',
    body: JSON.stringify({ kind: 'generate_map', boardId: 'b1', baseVersion: 2, input: { kind: 'topic', topic: 'Cells' } }),
    headers: { 'Content-Type': 'application/json' },
  })
  const first = JSON.parse((await res.text()).split('\n')[0]) as { jobId: string }
  return { ports, app, jobId: first.jobId }
}

function report(app: Hono<AiEnv>, jobId: string, body: unknown, user?: string) {
  return app.request(`/ai/jobs/${encodeURIComponent(jobId)}/outcome`, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(user ? { 'x-test-user': user } : {}) },
  })
}

describe('POST /ai/jobs/:jobId/outcome', () => {
  it('records the outcome on the caller\'s finished job and answers 204', async () => {
    const { ports, app, jobId } = await setup()
    const res = await report(app, jobId, outcome)
    expect(res.status).toBe(204)
    expect(await res.text()).toBe('')
    expect(ports.job(jobId)?.outcome).toEqual(outcome)
  })

  it('accepts an outcome without editedNodes', async () => {
    const { ports, app, jobId } = await setup()
    expect((await report(app, jobId, { decision: 'rejected', proposedNodes: 5, acceptedNodes: 0 })).status).toBe(204)
    expect(ports.job(jobId)?.outcome).toEqual({ decision: 'rejected', proposedNodes: 5, acceptedNodes: 0 })
  })

  it.each([
    ['an unknown decision', { ...outcome, decision: 'maybe' }],
    ['a missing count', { decision: 'accepted_all', proposedNodes: 5 }],
    ['a negative count', { ...outcome, proposedNodes: -1 }],
    ['a fractional count', { ...outcome, acceptedNodes: 1.5 }],
    ['more accepted than proposed', { ...outcome, acceptedNodes: 6 }],
    ['more edited than accepted', { ...outcome, editedNodes: 4 }],
    ['an unknown key', { ...outcome, note: 'hi' }],
    ['a body that is not JSON', '{nope'],
  ])('refuses %s with invalid_input and records nothing', async (_label, body) => {
    const { ports, app, jobId } = await setup()
    const res = await report(app, jobId, body)
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ kind: 'api_error', code: 'invalid_input', retryable: false })
    expect(ports.job(jobId)?.outcome).toBeNull()
  })

  it("answers not_found for someone else's job, as for a job that does not exist", async () => {
    const { ports, app, jobId } = await setup()
    for (const [id, user] of [[jobId, STRANGER], ['no-such-job', OWNER], ['x'.repeat(101), OWNER]] as const) {
      const res = await report(app, id, outcome, user)
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ kind: 'api_error', code: 'not_found' })
    }
    expect(ports.job(jobId)?.outcome).toBeNull()
  })

  it('answers conflict for a job that ended without a proposal', async () => {
    const { ports, app } = await setup()
    const { id } = await ports.jobs.start({ id: OWNER }, { kind: 'generate_map', boardId: 'b1' })
    await ports.jobs.finish(id, { status: 'error', errorCode: 'invalid_output', latencyMs: 5 })
    const res = await report(app, id, outcome)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'conflict' })
  })
})
