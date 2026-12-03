import { describe, expect, it } from 'vitest'
import { applyOps, checkBatch, OP_SCHEMA_VERSION, type Op } from '../shared/ops'
import { aiRecordings, expandNodeExample, generateMapTopic } from '../shared/fixtures/ai'
import { demoBoard } from '../shared/fixtures/demoBoard'
import { canSplitByBox, ghostBounds, opsForBoxes, stageProposal } from './proposal'

const doneOps = (r: { events: { type: string; batch?: { ops: Op[] } | null }[] }): Op[] => (r.events.find((e) => e.type === 'done')?.batch?.ops ?? []) as Op[]
const asBatch = (ops: Op[]) => ({ batchId: 'b', schemaVersion: OP_SCHEMA_VERSION, boardId: 'x', author: { type: 'ai' as const, id: 'j' }, ops, state: 'applied' as const, baseVersion: 0, createdAt: '2026-12-02T10:00:00Z' })

describe('stageProposal', () => {
  it('moves a generated map to the right of the existing board and it still validates', () => {
    const ops = doneOps(generateMapTopic as never)
    const s = stageProposal(demoBoard, ops)
    expect(s.error).toBeUndefined()
    const right = Math.max(...demoBoard.clusters.map((c) => c.x + c.w))
    const b = ghostBounds(s.ghosts)!
    expect(b.x).toBeGreaterThan(right)
    expect(s.proposedNodes).toBe(ops.filter((o) => o.op === 'add_node').length)
    expect(s.ghosts.nodes).toHaveLength(s.proposedNodes)
    expect(checkBatch(demoBoard, asBatch(s.ops)).errors).toEqual([])
  })

  it('on an empty board a generated map starts at (200, 200)', () => {
    const s = stageProposal({ clusters: [], nodes: [], edges: [] }, doneOps(generateMapTopic as never))
    const b = ghostBounds(s.ghosts)!
    expect(Math.round(b.x)).toBe(200)
    expect(Math.round(b.y)).toBe(200)
  })

  it('an expand proposal that attaches to existing nodes keeps its coordinates', () => {
    const ops = doneOps(expandNodeExample as never)
    const s = stageProposal(expandNodeExample.board, ops)
    expect(s.error).toBeUndefined()
    const first = ops.find((o) => o.op === 'add_node') as { x: number; y: number }
    expect(s.ghosts.nodes[0]).toMatchObject({ x: first.x, y: first.y })
  })

  it('reports why a proposal that does not fit this board cannot be applied', () => {
    const s = stageProposal({ clusters: [], nodes: [], edges: [] }, doneOps(expandNodeExample as never))
    expect(s.error).toMatch(/not found|missing/)
    expect(s.ghosts.nodes).toEqual([])
  })

  it('every recorded proposal stages cleanly on its own board', () => {
    for (const r of aiRecordings) {
      const ops = doneOps(r as never)
      if (!ops.length) continue
      expect(stageProposal(r.board, ops).error, r.name).toBeUndefined()
    }
  })
})

describe('opsForBoxes', () => {
  const ops: Op[] = [
    { op: 'add_cluster', id: 'A', name: 'A', theme: 'teal', x: 0, y: 0, w: 400, h: 300 },
    { op: 'add_cluster', id: 'B', name: 'B', theme: 'amber', x: 500, y: 0, w: 400, h: 300 },
    { op: 'add_node', id: 'a1', clusterId: 'A', kind: 'concept', title: 'a1', x: 40, y: 80 },
    { op: 'add_node', id: 'a2', clusterId: 'A', kind: 'concept', title: 'a2', x: 40, y: 200 },
    { op: 'add_node', id: 'b1', clusterId: 'B', kind: 'concept', title: 'b1', x: 540, y: 80 },
    { op: 'add_edge', id: 'e1', from: 'a1', to: 'a2', label: 'used in' },
    { op: 'add_edge', id: 'e2', from: 'a2', to: 'b1', label: 'used in' },
  ]
  const empty = { clusters: [], nodes: [], edges: [] }
  it('takes a box, its nodes and the edges inside it, leaving edges to other new boxes behind', () => {
    const sub = opsForBoxes(ops, new Set(['A']), empty)
    expect(sub.map((o) => o.op === 'add_edge' ? o.id : o.op === 'add_node' || o.op === 'add_cluster' ? o.id : '')).toEqual(['A', 'a1', 'a2', 'e1'])
    expect(checkBatch(empty, asBatch(sub)).errors).toEqual([])
  })
  it('after A is accepted, the rest (B and its edges, including the one from A) still applies', () => {
    const accepted = applyOps(empty, opsForBoxes(ops, new Set(['A']), empty))
    const subA = new Set(opsForBoxes(ops, new Set(['A']), empty))
    const rest = ops.filter((o) => !subA.has(o))
    expect(checkBatch(accepted, asBatch(rest)).errors).toEqual([])
  })
  it('splitting is offered only when there are several new boxes', () => {
    expect(canSplitByBox({ clusters: [], nodes: [], edges: [] })).toBe(false)
    expect(canSplitByBox(stageProposal(empty, ops).ghosts)).toBe(true)
  })
})
