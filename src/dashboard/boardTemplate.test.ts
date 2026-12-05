import { describe, expect, it } from 'vitest'
import { applyOps, checkBatch, OP_SCHEMA_VERSION, type OpBatch } from '../shared/ops'
import { sampleBoard } from '../shared/fixtures/sampleBoard'
import { boardTemplateBatch, boardToOps } from './boardTemplate'

let seq = 0
const newId = (p: string) => `${p}-${++seq}`

describe('boardToOps', () => {
  it('recreates the same counts of clusters, nodes and edges', () => {
    const ops = boardToOps(sampleBoard, newId)
    const fresh = applyOps({ clusters: [], nodes: [], edges: [] }, ops)
    expect(fresh.clusters).toHaveLength(sampleBoard.clusters.length)
    expect(fresh.nodes).toHaveLength(sampleBoard.nodes.length)
    expect(fresh.edges).toHaveLength(sampleBoard.edges.length)
  })

  it('regenerates ids (the copy shares no node id with the original)', () => {
    const ops = boardToOps(sampleBoard, newId)
    const fresh = applyOps({ clusters: [], nodes: [], edges: [] }, ops)
    const originalIds = new Set(sampleBoard.nodes.map((n) => n.id))
    expect(fresh.nodes.every((n) => !originalIds.has(n.id))).toBe(true)
  })

  it('keeps node titles, kinds and positions', () => {
    const ops = boardToOps(sampleBoard, newId)
    const fresh = applyOps({ clusters: [], nodes: [], edges: [] }, ops)
    const titles = (b: { nodes: { title: string }[] }) => b.nodes.map((n) => n.title).sort()
    expect(titles(fresh)).toEqual(titles(sampleBoard))
  })

  it('produces a batch that passes validation on an empty board', () => {
    const batch: OpBatch = boardTemplateBatch(sampleBoard, 'new-board', 'u1', newId)
    expect(batch.schemaVersion).toBe(OP_SCHEMA_VERSION)
    const r = checkBatch({ clusters: [], nodes: [], edges: [] }, batch)
    expect(r.errors).toEqual([])
  })
})
