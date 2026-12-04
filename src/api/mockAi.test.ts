import { describe, expect, it } from 'vitest'
import type { AiJobRequest, AiKeyTestRequest, AiStreamEvent } from '../shared/ai'
import { checkBatch, OP_SCHEMA_VERSION, type Op } from '../shared/ops'
import { createMockApi } from './index'

async function setup() {
  const api = createMockApi()
  await api.auth.signInWithEmail('ana@example.com')
  const [ws] = await api.workspaces.list()
  const project = await api.projects.create({ workspaceId: ws.id, folderId: null, name: 'Bio', type: 'study' })
  const [board] = await api.boards.list(project.id)
  return { api, board }
}

async function collect(run: AsyncIterable<AiStreamEvent>) {
  const out: AiStreamEvent[] = []
  for await (const ev of run) out.push(ev)
  return out
}

describe('mock AI chat', () => {
  it('answers a Friend turn without a proposal', async () => {
    const { api, board } = await setup()
    const req: AiJobRequest = { kind: 'chat', boardId: board.id, baseVersion: 0, conversationId: null, message: 'Help me learn photosynthesis' }
    const events = await collect(api.ai.run(req))
    expect(events.map((e) => e.type)).toEqual(['job', 'message_start', 'message_delta', 'message_delta', 'message_end', 'choices', 'usage', 'done'])
    const job = events[0]
    if (job.type !== 'job' || !job.conversationId) throw new Error('expected a new conversation id')
    expect(events.map((e) => (e.type === 'message_delta' ? e.text : '')).join('')).toContain('photosynthesis')
    expect(events[events.length - 1]).toEqual({ type: 'done', batch: null })

    // A follow-up turn keeps its conversation.
    const next = await collect(api.ai.run({ ...req, conversationId: job.conversationId, message: 'The basics' }))
    expect(next[0]).toMatchObject({ type: 'job', kind: 'chat', conversationId: job.conversationId })
  })

  it('ends a cancelled turn with a cancelled error', async () => {
    const { api, board } = await setup()
    const ac = new AbortController()
    ac.abort()
    const events = await collect(api.ai.run({ kind: 'chat', boardId: board.id, baseVersion: 0, conversationId: null, message: 'Hi' }, ac.signal))
    expect(events[events.length - 1]).toMatchObject({ type: 'error', code: 'cancelled' })
  })
})

describe('mock AI key test', () => {
  it('checks the key and model by their prefix, and answers unsupported for other providers', async () => {
    const { api } = await setup()
    expect(await api.ai.testKey({ provider: 'anthropic', apiKey: ' sk-ant-123 ', model: 'claude-opus-5-5' })).toEqual({ ok: true })
    expect(await api.ai.testKey({ provider: 'openai', apiKey: 'sk-proj-123' })).toEqual({ ok: true })
    expect(await api.ai.testKey({ provider: 'anthropic', apiKey: 'nope' })).toMatchObject({ ok: false, code: 'provider_auth', retryable: false })
    expect(await api.ai.testKey({ provider: 'openai', apiKey: 'sk-proj-123', model: 'claude-opus-5-5' })).toMatchObject({ ok: false, code: 'model_unavailable' })
    expect(await api.ai.testKey({ provider: 'gemini', apiKey: 'AIza123' })).toMatchObject({ ok: false, code: 'unsupported' })
  })

  it('rejects bad input with invalid_input and needs sign-in', async () => {
    const { api } = await setup()
    for (const bad of [{ provider: 'anthropic', apiKey: '  ' }, { provider: 'anthropic', apiKey: 'sk-ant 1' }, { provider: 'acme', apiKey: 'sk-1' }, { provider: 'openai', apiKey: 'sk-1', model: '' }]) {
      await expect(api.ai.testKey(bad as AiKeyTestRequest)).rejects.toMatchObject({ kind: 'api_error', code: 'invalid_input' })
    }
    await expect(createMockApi().ai.testKey({ provider: 'anthropic', apiKey: 'sk-ant-1' })).rejects.toMatchObject({ code: 'unauthorized' })
  })
})

describe('mock AI term menu (LX10)', () => {
  async function boardWithLink() {
    const { api, board } = await setup()
    const ops: Op[] = [
      { op: 'add_node', id: 'n1', clusterId: null, kind: 'concept', title: 'Tokenization', x: 0, y: 0 },
      { op: 'add_node', id: 'n2', clusterId: null, kind: 'concept', title: 'Stop words', x: 340, y: 0 },
      { op: 'add_edge', id: 'e1', from: 'n1', to: 'n2', label: 'used in' },
    ]
    const { version } = await api.boards.submitOps({ batchId: 'seed', schemaVersion: OP_SCHEMA_VERSION, boardId: board.id, author: { type: 'user', id: 'u' }, ops, state: 'applied', baseVersion: 0, createdAt: new Date().toISOString() })
    return { api, board, version }
  }

  it('answers in a message and proposes the term as a card that passes checkBatch', async () => {
    const { api, board, version } = await boardWithLink()
    const events = await collect(api.ai.run({ kind: 'explain_term', boardId: board.id, baseVersion: version, nodeId: 'n1', term: 'BPE', action: 'explain' }))
    expect(events.map((e) => e.type)).toEqual(['job', 'message_start', 'message_delta', 'message_end', 'ops', 'done'])
    const done = events[events.length - 1]
    if (done.type !== 'done' || !done.batch) throw new Error('expected a proposal')
    expect(done.batch.ops).toEqual([expect.objectContaining({ op: 'add_node', title: 'BPE' }), expect.objectContaining({ op: 'add_edge', to: 'n1', label: 'part of' })])
    expect(checkBatch((await api.boards.get(board.id)).snapshot, done.batch).ok).toBe(true)
  })

  it('highlights the linked nodes for related, with no proposal', async () => {
    const { api, board, version } = await boardWithLink()
    const events = await collect(api.ai.run({ kind: 'explain_term', boardId: board.id, baseVersion: version, nodeId: 'n1', term: 'tokens', action: 'related' }))
    expect(events.find((e) => e.type === 'action')).toEqual({ type: 'action', action: { kind: 'highlight', nodeIds: ['n2'] } })
    expect(events[events.length - 1]).toEqual({ type: 'done', batch: null })
  })
})
