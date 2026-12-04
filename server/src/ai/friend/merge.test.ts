import { describe, expect, it } from 'vitest'
import { demoBoard } from '../../../../src/shared/fixtures/demoBoard'
import { applyOps, checkBatch, OP_SCHEMA_VERSION, type Op } from '../../../../src/shared/ops'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { attachSourcesOps, fileMapOnBoard, replaceOps, starterBoxes } from './merge'

const batch = (ops: Op[]) => ({ batchId: 'b', schemaVersion: OP_SCHEMA_VERSION, boardId: 'b1', author: { type: 'ai', id: 'j' }, ops, state: 'proposed', baseVersion: 1, createdAt: '2026-12-04T00:00:00Z' })

/** The demo board with a map of file f1 accepted next to it: one box, two nodes that cite the file. */
const withFileMap: BoardSnapshot = applyOps(demoBoard, [
  { op: 'add_cluster', id: 'fc', name: 'NLP notes', theme: 'teal', x: 4000, y: 0, w: 600, h: 400 },
  { op: 'add_node', id: 'f-n1', clusterId: 'fc', kind: 'concept', title: 'Attention', x: 4050, y: 80, data: { sources: [{ fileId: 'f1', page: 4 }] } },
  { op: 'add_node', id: 'f-n2', clusterId: 'fc', kind: 'concept', title: 'Beam search', x: 4300, y: 80, data: { sources: [{ fileId: 'f1', page: 6 }] } },
])

describe('starter map (Friend FR10)', () => {
  it('is the boxes whose nodes are all concepts with no source', () => {
    expect(starterBoxes(demoBoard).map((s) => s.box.id)).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(starterBoxes(withFileMap).map((s) => s.box.id)).toEqual(['c1', 'c2', 'c3', 'c4'])
    const sourced = applyOps(demoBoard, [{ op: 'update_node', id: 'n1', patch: { sources: [{ fileId: 'f9' }] } }])
    expect(starterBoxes(sourced).map((s) => s.box.id)).toEqual(['c2', 'c3', 'c4'])
  })

  it('knows when the file map is on the board', () => {
    expect(fileMapOnBoard(demoBoard, 'f1')).toBe(false)
    expect(fileMapOnBoard(withFileMap, 'f1')).toBe(true)
  })
})

describe('attach as sources (Friend FR10)', () => {
  const pages = [
    { page: 1, text: 'Tokenization splits text into tokens. Then TF-IDF weighs them.' },
    { page: 2, text: 'Nothing about the rest here.' },
    { page: 3, text: 'More on tf idf, and precision & recall for evaluation.' },
  ]

  it('cites the file on every node whose title is in it, with the pages, keeping sources it had', () => {
    const board = applyOps(demoBoard, [{ op: 'update_node', id: 'n5', patch: { sources: [{ fileId: 'f0', page: 9 }] } }])
    const ops = attachSourcesOps(board, 'f1', pages)
    expect(ops).toEqual([
      { op: 'update_node', id: 'n1', patch: { sources: [{ fileId: 'f1', page: 1 }] } },
      { op: 'update_node', id: 'n5', patch: { sources: [{ fileId: 'f0', page: 9 }, { fileId: 'f1', page: 1 }, { fileId: 'f1', page: 3 }] } },
      { op: 'update_node', id: 'n11', patch: { sources: [{ fileId: 'f1', page: 3 }] } },
    ])
    expect(checkBatch(board, batch(ops)).ok).toBe(true)
  })

  it("takes the pages of a node of the file's map with the same title, and leaves that map's own nodes alone", () => {
    const ops = attachSourcesOps(withFileMap, 'f1', [])
    expect(ops).toEqual([{ op: 'update_node', id: 'n8', patch: { sources: [{ fileId: 'f1', page: 4 }] } }])
  })

  it('cites a file without pages as a whole, and matches whole words only', () => {
    expect(attachSourcesOps(demoBoard, 'f1', [{ page: null, text: 'Attention is all you need. Transformers everywhere.' }])).toEqual([
      { op: 'update_node', id: 'n8', patch: { sources: [{ fileId: 'f1' }] } },
    ])
  })

  it('proposes nothing when no title is in the file', () => {
    expect(attachSourcesOps(demoBoard, 'f1', [{ page: 1, text: 'Photosynthesis and the Calvin cycle.' }])).toEqual([])
  })
})

describe('replace the starter map (Friend FR10)', () => {
  it('deletes the starter boxes with their nodes and says so, leaving the file map', () => {
    const replaced = replaceOps(withFileMap)!
    expect(replaced.ops).toEqual(['c1', 'c2', 'c3', 'c4'].map((id) => ({ op: 'delete_cluster', id, keepNodes: false })))
    expect(replaced.warning).toBe(
      'This proposal deletes 4 boxes "1. Fundamentals & Text", "2. Representation", "3. Models & Architecture", "4. Evaluation" and the 12 nodes in them. Check them before you accept.',
    )
    expect(checkBatch(withFileMap, batch(replaced.ops)).ok).toBe(true)
    expect(applyOps(withFileMap, replaced.ops).nodes.map((n) => n.id)).toEqual(['f-n1', 'f-n2'])
  })

  it('has nothing to replace when no box is a starter map', () => {
    expect(replaceOps({ clusters: [], nodes: [], edges: [] })).toBeNull()
  })
})
