import { describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { AiStreamEvent, AssistantHistory } from '../../../../src/shared/ai'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import { checkBatch } from '../../../../src/shared/ops'
import { makePdf, MIME } from '../extract/testFiles'
import { FakeModelAdapter } from '../fakeModel'
import { MemoryAiPorts } from '../memoryPorts'
import { createAiRoutes, type AiEnv } from '../routes'
import { proposalText } from './run'

const OWNER = 'u-owner'
const OTHER = 'u-other'

function setup() {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: sampleBoard, version: 2, members: { [OWNER]: 'owner', [OTHER]: 'editor' } })
  ports.addBoard('empty', { projectId: 'p1', version: 0, members: { [OWNER]: 'owner' } })
  ports.addFile({ id: 'f1', name: 'cells.pdf', mimeType: MIME.pdf, bytes: makePdf([['Cells are the unit of life.', 'The nucleus holds DNA.']]), readers: [OWNER] })
  const model = new FakeModelAdapter()
  const logError = vi.fn()
  let n = 0
  const app = new Hono<AiEnv>()
  app.use('*', async (c, next) => {
    c.set('user', { id: c.req.header('x-test-user') ?? OWNER })
    await next()
  })
  app.route('/ai', createAiRoutes(ports, { model, newId: (prefix) => `${prefix}-${++n}`, now: () => new Date('2026-12-05T08:00:00Z'), logError }))
  return { app, ports, model, logError }
}

const headers = (user?: string) => ({ 'Content-Type': 'application/json', ...(user ? { 'x-test-user': user } : {}) })
const ask = (app: Hono<AiEnv>, body: unknown, user?: string) => app.request('/ai/assistant', { method: 'POST', body: JSON.stringify(body), headers: headers(user) })
const history = (app: Hono<AiEnv>, boardId: string, conversationId: string, user?: string) => app.request(`/ai/boards/${boardId}/conversations/${conversationId}`, { headers: headers(user) })

async function events(res: Response): Promise<AiStreamEvent[]> {
  expect(res.status).toBe(200)
  return (await res.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as AiStreamEvent)
}
function jobOf(evs: AiStreamEvent[]) {
  const job = evs[0]
  if (job.type !== 'job' || !job.conversationId) throw new Error(`expected a job event with a conversation, got ${JSON.stringify(job)}`)
  return { ...job, conversationId: job.conversationId }
}
const last = (evs: AiStreamEvent[]) => evs[evs.length - 1]

describe('POST /ai/assistant', () => {
  it('maps a file on an empty board, and keeps the message and the proposal in the conversation', async () => {
    const { app, ports } = setup()
    const evs = await events(await ask(app, { boardId: 'empty', baseVersion: 0, message: 'make me a map', fileIds: ['f1'] }))
    const job = jobOf(evs)
    expect(job.kind).toBe('generate_map')
    const done = last(evs)
    if (done.type !== 'done' || !done.batch) throw new Error('expected a proposal')
    expect(checkBatch((await ports.boards.get({ id: OWNER }, 'empty')).snapshot, done.batch).ok).toBe(true)

    const res = await history(app, 'empty', job.conversationId)
    expect(res.status).toBe(200)
    const body = (await res.json()) as AssistantHistory
    expect(body.conversationId).toBe(job.conversationId)
    expect(body.messages.map((m) => [m.role, m.text, m.batchId])).toEqual([
      ['user', 'make me a map', null],
      ['friend', proposalText(done.batch), done.batch.batchId],
    ])
  })

  it('sends a question to Friend, who keeps the conversation across messages', async () => {
    const { app } = setup()
    const first = await events(await ask(app, { boardId: 'b1', baseVersion: 2, message: 'Help me learn photosynthesis' }))
    const job = jobOf(first)
    expect(job.kind).toBe('chat')
    expect(first.some((e) => e.type === 'message_delta')).toBe(true)
    const second = await events(await ask(app, { boardId: 'b1', baseVersion: 2, message: 'quiz me', conversationId: job.conversationId }))
    expect(jobOf(second)).toMatchObject({ kind: 'chat', conversationId: job.conversationId })

    const body = (await (await history(app, 'b1', job.conversationId)).json()) as AssistantHistory
    expect(body.messages.map((m) => m.role)).toEqual(['user', 'friend', 'user', 'friend'])
    // Friend's own bookkeeping (e.g. a quiz answer) never leaves the server.
    expect(JSON.stringify(body)).not.toContain('friend_state')
  })

  it('explains the selected node in its own job, and names the same conversation', async () => {
    const { app } = setup()
    const chat = jobOf(await events(await ask(app, { boardId: 'b1', baseVersion: 2, message: 'hi' })))
    const nodeId = sampleBoard.nodes[0].id
    const evs = await events(await ask(app, { boardId: 'b1', baseVersion: 2, message: 'what is this?', selection: { nodeIds: [nodeId], clusterIds: [] }, conversationId: chat.conversationId }))
    expect(jobOf(evs)).toMatchObject({ kind: 'explain_term', conversationId: chat.conversationId })
    const answer = evs.filter((e) => e.type === 'message_delta').map((e) => (e.type === 'message_delta' ? e.text : '')).join('')
    const body = (await (await history(app, 'b1', chat.conversationId)).json()) as AssistantHistory
    expect(body.messages.slice(-2).map((m) => [m.role, m.text])).toEqual([['user', 'what is this?'], ['friend', answer.trim()]])
  })

  it("starts a new conversation for an id that isn't the caller's on this board", async () => {
    const { app } = setup()
    const mine = jobOf(await events(await ask(app, { boardId: 'b1', baseVersion: 2, message: 'hi' })))
    const stale = jobOf(await events(await ask(app, { boardId: 'b1', baseVersion: 2, message: 'hi', conversationId: 'not-a-conversation' })))
    expect(stale.conversationId).not.toBe(mine.conversationId)
    // Another user can't continue (or read) it either.
    const theirs = jobOf(await events(await ask(app, { boardId: 'b1', baseVersion: 2, message: 'hi', conversationId: mine.conversationId }, OTHER)))
    expect(theirs.conversationId).not.toBe(mine.conversationId)
    expect((await history(app, 'b1', mine.conversationId, OTHER)).status).toBe(404)
    // Nor is it found under another board.
    expect((await history(app, 'empty', mine.conversationId)).status).toBe(404)
  })

  it('refuses bad input and boards the caller cannot use before the stream', async () => {
    const { app, model } = setup()
    expect((await ask(app, { boardId: 'b1', baseVersion: 2, message: '   ' })).status).toBe(400)
    expect((await ask(app, { boardId: 'b1', baseVersion: 2, message: 'hi', kind: 'chat' })).status).toBe(400)
    expect((await ask(app, { boardId: 'b1', baseVersion: 9, message: 'hi' })).status).toBe(400)
    expect((await ask(app, { boardId: 'nope', baseVersion: 0, message: 'hi' })).status).toBe(404)
    expect((await ask(app, { boardId: 'empty', baseVersion: 0, message: 'map this', fileIds: ['missing'] })).status).toBe(404)
    expect(model.calls).toHaveLength(0)
  })

  it('still runs the job when the conversation cannot be written', async () => {
    const { app, ports, logError } = setup()
    ports.conversations.create = () => Promise.reject(new Error('db down'))
    const evs = await events(await ask(app, { boardId: 'empty', baseVersion: 0, message: '# Cells\n- Nucleus\n- Ribosome' }))
    expect(evs[0]).toMatchObject({ type: 'job', kind: 'import_markdown' })
    expect(evs[0]).not.toHaveProperty('conversationId')
    expect(last(evs)).toMatchObject({ type: 'done' })
    expect(logError).toHaveBeenCalledWith('assistant: could not keep a chat message', expect.any(Error))
  })
})

describe('proposalText', () => {
  it('counts the nodes and boxes of a proposal', () => {
    const batch = (ops: { op: string }[]) => ({ ops }) as never
    expect(proposalText(null)).toBe('Nothing to change on the board.')
    expect(proposalText(batch([{ op: 'add_cluster' }, { op: 'add_node' }, { op: 'add_node' }]))).toBe('Proposed 2 nodes in 1 box.')
    expect(proposalText(batch([{ op: 'add_node' }]))).toBe('Proposed 1 node.')
    expect(proposalText(batch([{ op: 'add_edge' }]))).toBe('Proposed some changes to the board.')
  })
})
