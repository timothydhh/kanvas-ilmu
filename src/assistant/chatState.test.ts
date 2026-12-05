import { describe, expect, it } from 'vitest'
import type { AiStreamEvent } from '../shared/ai'
import { OP_SCHEMA_VERSION, type OpBatch } from '../shared/ops'
import { canAccept, conversationKey, initialChat, orStop, reduceChat, selectionOf, withoutNodes, type ChatAction, type ChatItem, type ChatState } from './chatState'

const run = (state: ChatState, ...events: AiStreamEvent[]) => events.reduce((s, event) => reduceChat(s, { type: 'event', event }), state)
const batch = (ops: OpBatch['ops']): OpBatch => ({ batchId: 'batch-1', schemaVersion: OP_SCHEMA_VERSION, boardId: 'b1', author: { type: 'ai', id: 'job-1' }, ops, state: 'proposed', baseVersion: 1, createdAt: '2026-12-05T08:00:00Z' })
const sent = (text = 'hi') => reduceChat(initialChat(), { type: 'send', id: 'u1', text })

describe('reduceChat', () => {
  it('streams a Friend answer with its chips, sources and check, and keeps the conversation', () => {
    const s = run(
      sent('what is ATP?'),
      { type: 'job', jobId: 'job-1', batchId: 'batch-1', kind: 'chat', conversationId: 'conv-1' },
      { type: 'message_start', messageId: 'm1' },
      { type: 'message_delta', messageId: 'm1', text: 'ATP stores ' },
      { type: 'message_delta', messageId: 'm1', text: 'energy.' },
      { type: 'message_end', messageId: 'm1' },
      { type: 'choices', messageId: 'm1', options: [{ id: 'q', label: 'Quiz me' }] },
      { type: 'sources', messageId: 'm1', sources: [{ kind: 'file', fileId: 'f1', page: 4 }] },
      { type: 'fact_check', checks: [{ target: { messageId: 'm1' }, verdict: 'supported' }] },
      { type: 'done', batch: null },
    )
    expect(s.conversationId).toBe('conv-1')
    expect(s.running).toBe(false)
    expect(s.items).toEqual([
      { kind: 'user', id: 'u1', text: 'what is ATP?' },
      { kind: 'friend', id: 'm1', text: 'ATP stores energy.', streaming: false, choices: [{ id: 'q', label: 'Quiz me' }], sources: [{ kind: 'file', fileId: 'f1', page: 4 }], check: { target: { messageId: 'm1' }, verdict: 'supported' } },
    ])
  })

  it('shows what the job is doing while it runs', () => {
    let s = sent()
    expect(s).toMatchObject({ running: true, activity: 'Sending' })
    s = run(s, { type: 'job', jobId: 'j', batchId: 'b', kind: 'generate_map' })
    expect(s.activity).toBe('Making a map')
    s = run(s, { type: 'progress', stage: 'outline', fraction: 0.4 })
    expect(s.activity).toBe('Outlining')
  })

  it('ends with a proposal card that counts nodes, boxes and unsupported nodes', () => {
    const proposal = batch([
      { op: 'add_cluster', id: 'c1', name: 'Cells', theme: 'emerald', x: 0, y: 0, w: 400, h: 300 },
      { op: 'add_node', id: 'n1', clusterId: 'c1', kind: 'concept', title: 'Nucleus', x: 10, y: 10 },
      { op: 'add_node', id: 'n2', clusterId: 'c1', kind: 'concept', title: 'Pitfalls', x: 10, y: 90 },
    ])
    const checks = [{ target: { nodeId: 'n2' }, verdict: 'unsupported' as const }, { target: { nodeId: 'n1' }, verdict: 'supported' as const }, { target: { nodeId: 'elsewhere' }, verdict: 'unsupported' as const }]
    const s = run(sent(), { type: 'job', jobId: 'job-1', batchId: 'batch-1', kind: 'generate_map' }, { type: 'fact_check', checks }, { type: 'done', batch: proposal })
    expect(s.items[1]).toEqual({ kind: 'proposal', id: 'batch-1', jobId: 'job-1', batch: proposal, nodes: 2, boxes: 1, unsupported: ['n2'], status: 'new' })
    const decided = reduceChat(s, { type: 'proposal', id: 'batch-1', status: 'accepted' })
    expect(decided.items[1]).toMatchObject({ status: 'accepted' })
  })

  it('stops a streaming answer on an error, and says "Stopped." when cancelled', () => {
    const streaming = run(sent(), { type: 'job', jobId: 'j', batchId: 'b', kind: 'chat' }, { type: 'message_start', messageId: 'm1' })
    const failed = run(streaming, { type: 'error', code: 'provider_error', message: 'The model is busy.', retryable: true })
    expect(failed.items.slice(1)).toEqual([{ kind: 'friend', id: 'm1', text: '', streaming: false }, { kind: 'note', id: 'e-2', text: 'The model is busy.', tone: 'error' }])
    expect(failed.running).toBe(false)
    const stopped = run(streaming, { type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false })
    expect(stopped.items[2]).toMatchObject({ text: 'Stopped.', tone: 'info' })
  })

  it('shows the history after a reload, chips included, and can forget a lost conversation', () => {
    const action: ChatAction = {
      type: 'history',
      conversationId: 'conv-1',
      messages: [
        { id: 'a', role: 'user', text: 'quiz me', createdAt: '2026-12-05T08:00:00Z', batchId: null },
        { id: 'b', role: 'friend', text: 'Which organelle holds DNA?', createdAt: '2026-12-05T08:00:01Z', batchId: null, choices: { options: [{ id: 'x', label: 'Nucleus' }] } },
      ],
    }
    const s = reduceChat(initialChat('conv-1'), action)
    expect(s.items).toEqual([
      { kind: 'user', id: 'a', text: 'quiz me' },
      { kind: 'friend', id: 'b', text: 'Which organelle holds DNA?', streaming: false, choices: [{ id: 'x', label: 'Nucleus' }] },
    ])
    expect(reduceChat(s, { type: 'forget' }).conversationId).toBeNull()
  })

  it('reports a failure before the stream as an error note', () => {
    const s = reduceChat(sent(), { type: 'client_error', text: 'You are offline' })
    expect(s).toMatchObject({ running: false, activity: undefined })
    expect(s.items[1]).toEqual({ kind: 'note', id: 'c-1', text: 'You are offline', tone: 'error' })
  })
})

describe('withoutNodes', () => {
  it('drops the nodes and every op that refers to them', () => {
    const proposal = batch([
      { op: 'add_cluster', id: 'c1', name: 'Cells', theme: 'emerald', x: 0, y: 0, w: 400, h: 300 },
      { op: 'add_node', id: 'n1', clusterId: 'c1', kind: 'concept', title: 'Nucleus', x: 10, y: 10 },
      { op: 'add_node', id: 'n2', clusterId: 'c1', kind: 'concept', title: 'Pitfalls', x: 10, y: 90 },
      { op: 'add_edge', id: 'e1', from: 'n1', to: 'n2', label: 'part of' },
      { op: 'update_node', id: 'n2', patch: { takeaway: 'x' } },
      { op: 'move_nodes', moves: [{ id: 'n1', x: 0, y: 0 }, { id: 'n2', x: 5, y: 5 }] },
    ])
    expect(withoutNodes(proposal, ['n2']).ops).toEqual([proposal.ops[0], proposal.ops[1], { op: 'move_nodes', moves: [{ id: 'n1', x: 0, y: 0 }] }])
    expect(withoutNodes(proposal, [])).toBe(proposal)
  })
})

describe('helpers', () => {
  it('keys the stored conversation by user and board, and sends a selection only when there is one', () => {
    expect(conversationKey('u1', 'b1')).toBe('knot.assistant.u1.b1')
    expect(selectionOf([])).toBeUndefined()
    expect(selectionOf(['n1'])).toEqual({ nodeIds: ['n1'], clusterIds: [] })
  })
})

describe('history', () => {
  it("shows a reloaded answer's chips, sources and fact-check badge again (U14)", () => {
    const s = reduceChat(initialChat(), {
      type: 'history',
      conversationId: 'conv-1',
      messages: [
        { id: 'm1', role: 'user', text: 'What is the Calvin cycle?', createdAt: '2026-12-05T08:00:00Z', batchId: null },
        { id: 'm2', role: 'friend', text: 'It fixes CO2 into sugar.', createdAt: '2026-12-05T08:00:01Z', batchId: null, sources: [{ kind: 'file', fileId: 'f1', page: 2 }], check: { verdict: 'partly', note: 'Part of this goes beyond your material.' } },
        { id: 'm3', role: 'friend', text: 'Ready for a question?', createdAt: '2026-12-05T08:00:02Z', batchId: null, choices: { options: [{ id: 'yes', label: 'Yes' }] } },
      ],
    })
    expect(s.conversationId).toBe('conv-1')
    expect(s.items[1]).toMatchObject({ kind: 'friend', sources: [{ kind: 'file', fileId: 'f1', page: 2 }], check: { target: { messageId: 'm2' }, verdict: 'partly', note: 'Part of this goes beyond your material.' } })
    expect(s.items[2]).toMatchObject({ kind: 'friend', choices: [{ id: 'yes', label: 'Yes' }] })
    expect(s.items[2]).not.toHaveProperty('check')
    expect(s.items[2]).not.toHaveProperty('sources')
  })
})

describe('canAccept', () => {
  const proposal = (nodes: number, unsupported: string[]): Extract<ChatItem, { kind: 'proposal' }> =>
    ({ kind: 'proposal', id: 'p1', jobId: 'job-1', batch: batch([]), nodes, boxes: 0, unsupported, status: 'new' })

  it('needs a node the fact-check did not flag, but takes a proposal of links only', () => {
    expect(canAccept(proposal(3, []))).toBe(true)
    expect(canAccept(proposal(3, ['a', 'b']))).toBe(true)
    expect(canAccept(proposal(2, ['a', 'b']))).toBe(false)
    expect(canAccept(proposal(0, []))).toBe(true)
  })
})

describe('orStop', () => {
  it('gives the result, or stops as soon as the signal aborts', async () => {
    await expect(orStop(Promise.resolve(4), new AbortController().signal)).resolves.toBe(4)
    await expect(orStop(Promise.reject(new Error('upload failed')), new AbortController().signal)).rejects.toThrow('upload failed')

    const ctrl = new AbortController()
    const slow = orStop(new Promise<number>(() => {}), ctrl.signal)
    ctrl.abort()
    await expect(slow).rejects.toHaveProperty('name', 'AbortError')
    await expect(orStop(Promise.resolve(1), ctrl.signal)).rejects.toHaveProperty('name', 'AbortError')
  })
})
