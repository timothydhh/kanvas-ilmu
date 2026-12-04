import { describe, expect, it } from 'vitest'
import type { AiJobRequest, AiKeyTestRequest, AiStreamEvent, AssistantRequest } from '../shared/ai'
import { checkBatch, OP_SCHEMA_VERSION, type Op } from '../shared/ops'
import type { BoardSnapshot } from '../shared/types'
import { createMockApi } from './index'
import { mockRoute, mockSearch, runMockAssistant } from './mockAi'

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

describe('mock assistant (U11)', () => {
  const seed = (boardId: string, ops: Op[]) => ({ batchId: 'seed', schemaVersion: OP_SCHEMA_VERSION, boardId, author: { type: 'user' as const, id: 'u' }, ops, state: 'applied' as const, baseVersion: 0, createdAt: new Date().toISOString() })
  const jobOf = (events: AiStreamEvent[]) => {
    const job = events[0]
    if (job.type !== 'job' || !job.conversationId) throw new Error('expected a job event with a conversation')
    return job
  }

  it('routes by the rules in AssistantRequest', async () => {
    const empty = { clusters: [], nodes: [], edges: [] }
    const one = { ...empty, nodes: [{ id: 'n1', clusterId: null, kind: 'concept' as const, title: 'Calvin cycle', x: 0, y: 0 }] }
    const base = { boardId: 'b1', baseVersion: 1 }
    const route = (req: Partial<AssistantRequest>, snapshot = one) => mockRoute({ ...base, message: '', ...req }, snapshot, 'conv-1')
    expect(route({ message: 'make me a map', fileIds: ['f1'] }, empty)).toMatchObject({ kind: 'generate_map', input: { kind: 'file', fileId: 'f1' } })
    expect(route({ message: 'expand this', selection: { nodeIds: ['n1'], clusterIds: [] } })).toMatchObject({ kind: 'expand_node', nodeId: 'n1', mode: 'deeper' })
    expect(route({ message: 'What is the Calvin cycle?', selection: { nodeIds: ['n1'], clusterIds: [] } })).toMatchObject({ kind: 'explain_term', nodeId: 'n1', term: 'the Calvin cycle', action: 'explain' })
    expect(route({ message: '# Cells\n- Nucleus\n- Ribosome' })).toMatchObject({ kind: 'import_markdown' })
    expect(route({ message: 'quiz me', fileIds: ['f1'] })).toEqual({ ...base, kind: 'chat', conversationId: 'conv-1', message: 'quiz me', attachments: [{ fileId: 'f1' }] })
    // "What is" with nothing selected is a question for Friend.
    expect(route({ message: 'What is the Calvin cycle?' })).toMatchObject({ kind: 'chat' })
  })

  it('keeps the conversation, cites the selected nodes, and shows the chat again in history', async () => {
    const { api, board } = await setup()
    const { version } = await api.boards.submitOps(seed(board.id, [{ op: 'add_node', id: 'n1', clusterId: null, kind: 'concept', title: 'Photosynthesis', x: 0, y: 0 }]))
    const first = await collect(api.ai.assistant({ boardId: board.id, baseVersion: version, message: 'help me learn this', selection: { nodeIds: ['n1'], clusterIds: [] } }))
    const job = jobOf(first)
    expect(job.kind).toBe('chat')
    const start = first.find((e) => e.type === 'message_start')
    if (start?.type !== 'message_start') throw new Error('expected a message')
    expect(first).toContainEqual({ type: 'sources', messageId: start.messageId, sources: [{ kind: 'node', nodeId: 'n1' }] })

    const second = await collect(api.ai.assistant({ boardId: board.id, baseVersion: version, message: 'quiz me', conversationId: job.conversationId }))
    expect(jobOf(second).conversationId).toBe(job.conversationId)
    const history = await api.ai.history(board.id, job.conversationId!)
    expect(history.conversationId).toBe(job.conversationId)
    expect(history.messages.map((m) => [m.role, m.text.slice(0, 10)])).toEqual([['user', 'help me le'], ['friend', 'Mock reply'], ['user', 'quiz me'], ['friend', 'Mock reply']])
    expect(history.messages[1]).toMatchObject({ id: start.messageId, batchId: null, sources: [{ kind: 'node', nodeId: 'n1' }], choices: { options: expect.any(Array) } })
  })

  it('starts a new conversation for an id it does not know, and history is not_found for it', async () => {
    const { api, board } = await setup()
    const events = await collect(api.ai.assistant({ boardId: board.id, baseVersion: 0, message: 'hi', conversationId: 'conv-stale' }))
    expect(jobOf(events).conversationId).not.toBe('conv-stale')
    await expect(api.ai.history(board.id, 'conv-stale')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('makes a map from an attached file on an empty board, with a fact-check that flags a node', async () => {
    const { api, board } = await setup()
    const events = await collect(api.ai.assistant({ boardId: board.id, baseVersion: 0, message: 'make me a map', fileIds: ['f1'] }))
    expect(jobOf(events).kind).toBe('generate_map')
    const check = events.find((e) => e.type === 'fact_check')
    const done = events[events.length - 1]
    if (check?.type !== 'fact_check' || done.type !== 'done' || !done.batch) throw new Error('expected a checked proposal')
    expect(events.indexOf(check)).toBe(events.length - 2)
    expect(check.checks).toHaveLength(done.batch.ops.filter((o) => o.op === 'add_node').length)
    const history = await api.ai.history(board.id, jobOf(events).conversationId!)
    expect(history.messages[1]).toMatchObject({ role: 'friend', text: 'Proposed 4 nodes.', batchId: done.batch.batchId })
  })

  it('flags a node titled with "pitfall" as unsupported', async () => {
    const events: AiStreamEvent[] = []
    for await (const e of runMockAssistant({ boardId: 'b1', baseVersion: 0, message: '# Cells\n- Common pitfalls\n- Nucleus' }, undefined, {
      board: () => ({ snapshot: { clusters: [], nodes: [], edges: [] }, version: 0 }),
      newId: (() => { let n = 0; return (p: string) => `${p}-${++n}` })(),
      sleep: async () => {},
      now: () => '2026-12-05T08:00:00Z',
      conversations: { open: () => 'conv-1', append: () => {} },
    })) events.push(e)
    const check = events.find((e) => e.type === 'fact_check')
    if (check?.type !== 'fact_check') throw new Error('expected a fact-check')
    expect(check.checks.map((c) => c.verdict)).toEqual(['unsupported', 'supported'])
  })
})

describe('mock search (U13)', () => {
  const board: BoardSnapshot = {
    clusters: [{ id: 'c1', name: 'Cells', theme: 'emerald', x: 0, y: 0, w: 400, h: 300 }],
    nodes: [
      { id: 'n1', clusterId: 'c1', kind: 'concept', title: 'Mitochondria', takeaway: 'They make ATP.', x: 0, y: 0 },
      { id: 'n2', clusterId: null, kind: 'concept', title: 'ATP synthase', x: 0, y: 0 },
      { id: 'n3', clusterId: null, kind: 'concept', title: 'Ribosome', x: 0, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n3', label: 'used in' }],
  }

  it('finds nodes by title first, then by takeaway, within the scope, and never the web', () => {
    expect(mockSearch({ projectId: 'p1', boardId: 'b1', query: 'ATP' }, board).results.map((r) => [r.nodeId, r.confidence, r.source])).toEqual([
      ['n2', 1, 'board'],
      ['n1', 0.5, 'board'],
    ])
    expect(mockSearch({ projectId: 'p1', boardId: 'b1', query: 'ATP', scope: { clusterId: 'c1' } }, board).results.map((r) => r.nodeId)).toEqual(['n1'])
    expect(mockSearch({ projectId: 'p1', boardId: 'b1', query: 'ribosome', scope: { nodeId: 'n1' } }, board).results.map((r) => r.nodeId)).toEqual(['n3'])
    expect(mockSearch({ projectId: 'p1', query: 'ATP' }, null)).toEqual({ results: [] })
  })

  it('searches the board through the mock API, and refuses a blank query', async () => {
    const { api, board: b } = await setup()
    const found = await api.ai.search({ projectId: b.projectId, boardId: b.id, query: 'zzz-nothing' })
    expect(found).toEqual({ results: [] })
    await expect(api.ai.search({ projectId: b.projectId, query: ' ' })).rejects.toMatchObject({ code: 'invalid_input' })
    expect(() => mockSearch({ projectId: 'p1', query: '  ' }, board)).toThrow()
  })
})
