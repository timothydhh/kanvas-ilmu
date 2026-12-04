import { describe, expect, it } from 'vitest'
import type { AiStreamEvent } from '../../ai'
import { checkBatch, OP_SCHEMA_VERSION, type Op, type OpBatch } from '../../ops'
import type { BoardSnapshot, Id } from '../../types'
import { aiRecordings, toNdjson } from './index'

const TERMINAL = new Set(['done', 'error'])
// Temporary keys are what a model emits before the server maps them to final ids.
const TEMP_KEY = /^(tmp|temp|\$)/i

const opsOf = (events: AiStreamEvent[]): Op[] => events.flatMap((e) => (e.type === 'ops' ? e.ops : []))

function addedIds(ops: Op[]): Id[] {
  return ops.flatMap((o) => (o.op === 'add_cluster' || o.op === 'add_node' || o.op === 'add_edge' ? [o.id] : []))
}

function boardIds(b: BoardSnapshot): Set<Id> {
  return new Set([...b.clusters.map((c) => c.id), ...b.nodes.map((n) => n.id), ...b.edges.map((e) => e.id)])
}

describe.each(aiRecordings)('$name', ({ board, request, events }) => {
  const job = events[0]
  const last = events[events.length - 1]

  it('starts with job and ends with one terminal event', () => {
    expect(job.type).toBe('job')
    if (job.type !== 'job') return
    expect(job.kind).toBe(request.kind)
    expect(TERMINAL.has(last.type)).toBe(true)
    expect(events.filter((e) => TERMINAL.has(e.type))).toHaveLength(1)
    if (request.kind === 'chat') {
      expect(job.conversationId).toBeTruthy()
      if (request.conversationId !== null) expect(job.conversationId).toBe(request.conversationId)
    }
  })

  it('streams ops that pass checkBatch at baseVersion, one event at a time', () => {
    if (job.type !== 'job') throw new Error('first event must be job')
    let current = board
    for (const ev of events) {
      if (ev.type !== 'ops') continue
      const partial: OpBatch = {
        batchId: job.batchId, schemaVersion: OP_SCHEMA_VERSION, boardId: request.boardId, author: { type: 'ai', id: job.jobId },
        ops: ev.ops, state: 'proposed', baseVersion: request.baseVersion, createdAt: '2026-12-03T00:00:00Z',
      }
      const checked = checkBatch(current, partial)
      expect(checked.errors).toEqual([])
      if (checked.ok) current = checked.result
    }
  })

  it('ends with the whole proposal, or null for a chat turn or term answer that proposed nothing', () => {
    if (job.type !== 'job' || last.type !== 'done') throw new Error('expected job ... done')
    const streamed = opsOf(events)
    if (last.batch === null) {
      expect(['chat', 'explain_term']).toContain(request.kind)
      expect(streamed).toEqual([])
      return
    }
    expect(last.batch.ops).toEqual(streamed)
    expect(last.batch).toMatchObject({
      batchId: job.batchId, boardId: request.boardId, baseVersion: request.baseVersion,
      state: 'proposed', schemaVersion: OP_SCHEMA_VERSION, author: { type: 'ai', id: job.jobId },
    })
    expect(checkBatch(board, last.batch).errors).toEqual([])
  })

  it('uses final ids that are new to the board', () => {
    const ids = addedIds(opsOf(events))
    expect(new Set(ids).size).toBe(ids.length)
    const existing = boardIds(board)
    for (const id of ids) {
      expect(existing.has(id)).toBe(false)
      expect(id).not.toMatch(TEMP_KEY)
    }
  })

  it('places every new node, inside its box when it has one', () => {
    const ops = opsOf(events)
    const boxes = new Map([
      ...board.clusters.map((c) => [c.id, c] as const),
      ...ops.flatMap((o) => (o.op === 'add_cluster' ? [[o.id, o] as const] : [])),
    ])
    for (const o of ops) {
      if (o.op !== 'add_node') continue
      expect(Number.isFinite(o.x) && Number.isFinite(o.y)).toBe(true)
      const box = o.clusterId === null ? undefined : boxes.get(o.clusterId)
      if (!box) continue
      expect(o.x).toBeGreaterThanOrEqual(box.x)
      expect(o.x).toBeLessThan(box.x + box.w)
      expect(o.y).toBeGreaterThanOrEqual(box.y)
      expect(o.y).toBeLessThan(box.y + box.h)
    }
  })

  it('opens and closes every message, and points actions at things that exist', () => {
    const open = new Set<Id>()
    const closed = new Set<Id>()
    for (const ev of events) {
      if (ev.type === 'message_start') open.add(ev.messageId)
      if (ev.type === 'message_delta') expect(open.has(ev.messageId) && !closed.has(ev.messageId)).toBe(true)
      if (ev.type === 'message_end') closed.add(ev.messageId)
      if (ev.type === 'choices') expect(closed.has(ev.messageId)).toBe(true)
    }
    expect([...open]).toEqual([...closed])

    const known = new Set([...boardIds(board), ...addedIds(opsOf(events))])
    for (const ev of events) {
      if (ev.type === 'action' && ev.action.kind === 'highlight') for (const id of ev.action.nodeIds) expect(known.has(id)).toBe(true)
      if (ev.type !== 'action' || ev.action.kind !== 'focus') continue
      const t = ev.action.target
      const id = 'nodeId' in t ? t.nodeId : 'clusterId' in t ? t.clusterId : undefined
      if (id !== undefined) expect(known.has(id)).toBe(true)
    }
  })

  it('round-trips through NDJSON', () => {
    const wire = toNdjson(events)
    expect(wire.endsWith('\n')).toBe(true)
    expect(wire.trimEnd().split('\n').map((line) => JSON.parse(line))).toEqual(events)
  })
})
