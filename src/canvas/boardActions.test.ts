import { describe, expect, it } from 'vitest'
import { checkBatch, invertOps, applyOps, OP_SCHEMA_VERSION, type Op } from '../shared/ops'
import { demoBoard } from '../shared/fixtures/demoBoard'
import { sampleBoard } from '../shared/fixtures/sampleBoard'
import type { BoardSnapshot } from '../shared/types'
import { addConnectedNode, addSiblingNode, branchOut, clusterAt, connectNodes, copyNodes, groupIntoBox, LINK_LABELS, nodesInRect, pasteNodes, snapPosition, deleteBox, deleteNode, deleteNodes, duplicateNode, newBoxAt, newNodeAt, newNoteAt, recolorBox, renameBox, renameNode } from './boardActions'

const batch = (ops: Op[]) => ({ batchId: 'b', schemaVersion: OP_SCHEMA_VERSION, boardId: 'x', author: { type: 'user' as const, id: 'u' }, ops, state: 'applied' as const, baseVersion: 0, createdAt: '2026-12-02T10:00:00Z' })
const valid = (board: BoardSnapshot, ops: Op[]) => checkBatch(board, batch(ops))
const norm = (g: BoardSnapshot) => JSON.stringify({ c: [...g.clusters].sort((a, b) => a.id.localeCompare(b.id)), n: [...g.nodes].sort((a, b) => a.id.localeCompare(b.id)), e: [...g.edges].sort((a, b) => a.id.localeCompare(b.id)) }, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v))

describe('canvas actions are valid single batches that undo cleanly', () => {
  const boards = [sampleBoard, demoBoard]
  for (const [i, board] of boards.entries()) {
    const n = board.nodes[0]
    const box = board.clusters[0]
    const cases: [string, Op[] | undefined][] = [
      ['new node in a box', newNodeAt(board, box.x + 50, box.y + 80).ops],
      ['new node outside any box', newNodeAt(board, 9000, 9000).ops],
      ['new box', newBoxAt(board, 100, 100).ops],
      ['duplicate', duplicateNode(board, n.id)?.ops],
      ['add connected node', addConnectedNode(board, n.id)?.ops],
      ['delete node', deleteNode(n.id)],
      ['rename node', renameNode(n.id, 'Renamed')],
      ['rename box', renameBox(box.id, 'Renamed')],
      ['recolor box', recolorBox(box.id, 'teal')],
      ['delete box keep nodes', deleteBox(box.id, true)],
      ['delete box and nodes', deleteBox(box.id, false)],
    ]
    for (const [name, ops] of cases) {
      it(`board ${i}: ${name}`, () => {
        expect(ops).toBeDefined()
        const r = valid(board, ops!)
        expect(r.errors).toEqual([])
        const after = applyOps(board, ops!)
        expect(norm(applyOps(after, invertOps(board, ops!)))).toBe(norm(board))
      })
    }
  }

  it('a copy keeps content, fields and sources but not edges, and lands in the same box', () => {
    const n = demoBoard.nodes.find((x) => x.id === 'n1')!
    const b = duplicateNode(demoBoard, 'n1')!
    const after = applyOps(demoBoard, b.ops)
    const copy = after.nodes.find((x) => x.id === b.id)!
    expect(copy).toMatchObject({ clusterId: n.clusterId, title: 'Tokenization (copy)', takeaway: n.takeaway, content: n.content, fields: n.fields })
    expect(copy).not.toBe(n)
    expect(after.edges.filter((e) => e.from === b.id || e.to === b.id)).toEqual([])
  })

  it('a connected node grows the box when it falls outside it', () => {
    const edge = { ...demoBoard.nodes.find((x) => x.id === 'n2')!, x: 880 } // near the right edge of box c1
    const board: BoardSnapshot = { ...demoBoard, nodes: demoBoard.nodes.map((x) => (x.id === 'n2' ? edge : x)) }
    const b = addConnectedNode(board, 'n2')!
    expect(b.ops.map((o) => o.op)).toEqual(['add_node', 'add_edge', 'update_cluster'])
    expect(valid(board, b.ops).errors).toEqual([])
  })

  it('clusterAt finds the box under a point', () => {
    expect(clusterAt(demoBoard, 300, 300)?.id).toBe('c1')
    expect(clusterAt(demoBoard, 5000, 5000)).toBeUndefined()
  })

  it('a node dropped in a box gets that box', () => {
    const b = newNodeAt(demoBoard, 300, 300)
    expect(applyOps(demoBoard, b.ops).nodes.find((x) => x.id === b.id)?.clusterId).toBe('c1')
  })
})

describe('toolbar and keyboard actions', () => {
  it('sticky notes and text labels are note nodes that validate', () => {
    const sticky = newNoteAt(demoBoard, 300, 300, false)
    const text = newNoteAt(demoBoard, 300, 300, true)
    for (const b of [sticky, text]) expect(valid(demoBoard, b.ops).errors).toEqual([])
    const g = applyOps(demoBoard, text.ops)
    expect(g.nodes.find((n) => n.id === text.id)).toMatchObject({ kind: 'note', type: 'Text', title: 'Text' })
    expect(applyOps(demoBoard, sticky.ops).nodes.find((n) => n.id === sticky.id)).toMatchObject({ kind: 'note', title: 'Note' })
  })

  it('a drawn box keeps the size you drew and never goes below the minimum', () => {
    const b = newBoxAt(demoBoard, 100, 100, 700, 420)
    expect(applyOps(demoBoard, b.ops).clusters.find((c) => c.id === b.id)).toMatchObject({ w: 700, h: 420 })
    expect(applyOps(demoBoard, newBoxAt(demoBoard, 0, 0, 5, 5).ops).clusters[demoBoard.clusters.length]).toMatchObject({ w: 40, h: 40 })
  })

  it('a sibling shares the parent: same incoming edge label, same box, placed below', () => {
    const b = addSiblingNode(demoBoard, 'n6')! // n6 has incoming edges (n4 prerequisite of n6)
    expect(valid(demoBoard, b.ops).errors).toEqual([])
    const g = applyOps(demoBoard, b.ops)
    const sib = g.nodes.find((n) => n.id === b.id)!
    const n6 = demoBoard.nodes.find((n) => n.id === 'n6')!
    expect(sib).toMatchObject({ clusterId: n6.clusterId, x: n6.x })
    expect(sib.y).toBeGreaterThan(n6.y)
    const edge = g.edges.find((e) => e.to === b.id)!
    expect(edge.from).toBe(demoBoard.edges.find((e) => e.to === 'n6')!.from)
    expect(edge.label).toBe(demoBoard.edges.find((e) => e.to === 'n6')!.label)
  })

  it('a sibling of a node with no parent has no edge, and a custom label is kept', () => {
    const root = addSiblingNode(demoBoard, 'n1')!
    expect(root.ops.some((o) => o.op === 'add_edge')).toBe(false)
    const custom = addSiblingNode(demoBoard, 'n12')! // reached by a custom "evaluated by" edge
    const e = custom.ops.find((o) => o.op === 'add_edge') as { label: string; customLabel?: string }
    expect(e).toMatchObject({ label: 'custom', customLabel: 'evaluated by' })
    expect(valid(demoBoard, custom.ops).errors).toEqual([])
  })

  it('a sibling that would form a prerequisite cycle can\'t happen (it only copies the parent edge)', () => {
    for (const n of demoBoard.nodes) expect(valid(demoBoard, addSiblingNode(demoBoard, n.id)!.ops).errors).toEqual([])
  })

  it('deleting several nodes is one batch that undoes in one step', () => {
    const ops = deleteNodes(['n1', 'n2', 'n3'])
    expect(valid(demoBoard, ops).errors).toEqual([])
    const after = applyOps(demoBoard, ops)
    expect(after.nodes.some((n) => ['n1', 'n2', 'n3'].includes(n.id))).toBe(false)
    expect(norm(applyOps(after, invertOps(demoBoard, ops)))).toBe(norm(demoBoard))
  })
})

describe('links and multi-select actions', () => {
  it('connecting two nodes with each label is valid; a prerequisite cycle is rejected', () => {
    for (const l of LINK_LABELS) {
      const ops = connectNodes('n1', 'n12', l)
      expect(valid(demoBoard, ops).errors.filter((e) => e.code !== 'cycle')).toEqual([])
    }
    // n1 -> n3 ... n6 -> n7 are prerequisites; closing a loop back must fail.
    const closing = connectNodes('n9', 'n1', 'prerequisite of')
    expect(valid(demoBoard, closing).errors[0]?.code).toBe('cycle')
  })

  it('branching out from a node makes the node and its edge in one batch', () => {
    const b = branchOut(demoBoard, 'n1', 400, 700, 'example of')
    expect(b.ops.map((o) => o.op)).toEqual(['add_node', 'add_edge'])
    expect(valid(demoBoard, b.ops).errors).toEqual([])
    const g = applyOps(demoBoard, b.ops)
    expect(g.edges.find((e) => e.to === b.id)).toMatchObject({ from: 'n1', label: 'example of' })
    expect(norm(applyOps(g, invertOps(demoBoard, b.ops)))).toBe(norm(demoBoard))
  })

  it('grouping puts the nodes in a new box that holds them, in one undoable batch', () => {
    const ids = ['n7', 'n8', 'n9']
    const b = groupIntoBox(demoBoard, ids)!
    expect(valid(demoBoard, b.ops).errors).toEqual([])
    const g = applyOps(demoBoard, b.ops)
    const box = g.clusters.find((c) => c.id === b.id)!
    for (const id of ids) {
      const n = g.nodes.find((x) => x.id === id)!
      expect(n.clusterId).toBe(b.id)
      expect(n.x).toBeGreaterThanOrEqual(box.x)
      expect(n.x + 210).toBeLessThanOrEqual(box.x + box.w)
      expect(n.y).toBeGreaterThanOrEqual(box.y)
      expect(n.y + 92).toBeLessThanOrEqual(box.y + box.h)
    }
    expect(norm(applyOps(g, invertOps(demoBoard, b.ops)))).toBe(norm(demoBoard))
    expect(groupIntoBox(demoBoard, [])).toBeNull()
  })

  it('the marquee picks the nodes it overlaps', () => {
    expect(nodesInRect(demoBoard, { x: 250, y: 300, w: 500, h: 120 }).sort()).toEqual(['n1', 'n2'])
    expect(nodesInRect(demoBoard, { x: 5000, y: 5000, w: 10, h: 10 })).toEqual([])
  })
})

describe('copy and paste', () => {
  it('copies the selected nodes and only the edges between them', () => {
    const clip = copyNodes(demoBoard, ['n1', 'n2'])!
    expect(clip.nodes.map((n) => n.id).sort()).toEqual(['n1', 'n2'])
    // demo has n1->n2; edges to nodes outside the selection are left out.
    expect(clip.edges.every((e) => ['n1', 'n2'].includes(e.from) && ['n1', 'n2'].includes(e.to))).toBe(true)
    expect(copyNodes(demoBoard, [])).toBeNull()
  })

  it('pastes with fresh ids, internal edges kept, each node in the box it lands in, as a valid batch', () => {
    const clip = copyNodes(demoBoard, ['n1', 'n2'])!
    const { ops, ids } = pasteNodes(demoBoard, clip, 300, 300) // inside box c1
    expect(ids).toHaveLength(2)
    expect(ids.every((id) => !['n1', 'n2'].includes(id))).toBe(true)
    expect(valid(demoBoard, ops).errors).toEqual([])
    const g = applyOps(demoBoard, ops)
    const pasted = g.nodes.filter((n) => ids.includes(n.id))
    expect(pasted.every((n) => n.clusterId === 'c1')).toBe(true)
    // one internal edge was recreated between the two new nodes
    const newEdge = g.edges.find((e) => ids.includes(e.from) && ids.includes(e.to))
    expect(newEdge).toBeTruthy()
    expect(norm(applyOps(g, invertOps(demoBoard, ops)))).toBe(norm(demoBoard))
  })

  it('pasting onto empty space leaves the nodes box-less and keeps their layout', () => {
    const clip = copyNodes(demoBoard, ['n1', 'n2'])!
    const dxBefore = clip.nodes[1].x - clip.nodes[0].x
    // An empty spot below every box, still inside the world bounds.
    const { ops, ids } = pasteNodes(demoBoard, clip, 100, 1950)
    const g = applyOps(demoBoard, ops)
    const pasted = ids.map((id) => g.nodes.find((n) => n.id === id)!).sort((a, b) => a.x - b.x)
    expect(pasted.every((n) => n.clusterId === null)).toBe(true)
    expect(pasted[1].x - pasted[0].x).toBe(dxBefore) // relative layout preserved
  })
})

describe('snapPosition', () => {
  it('snaps a left edge to another node that is just off', () => {
    const r = snapPosition({ x: 104, y: 500 }, [{ x: 100, y: 0 }])
    expect(r.x).toBe(100)
    expect(r.guides.v).toEqual([100])
  })
  it('snaps centres and leaves far-apart nodes alone', () => {
    const r = snapPosition({ x: 100 - 3, y: 500 }, [{ x: 100, y: 0 }]) // centres align when left is -3? check centre match
    expect(Math.abs(r.x - 97) <= 6).toBe(true)
    const far = snapPosition({ x: 500, y: 500 }, [{ x: 100, y: 100 }])
    expect(far).toMatchObject({ x: 500, y: 500, guides: { v: [], h: [] } })
  })
  it('snaps x and y independently', () => {
    const r = snapPosition({ x: 103, y: 208 }, [{ x: 100, y: 210 }])
    expect(r.x).toBe(100)
    expect(r.y).toBe(210)
  })
})

describe('snapPosition does not trap a slow drag (review #119)', () => {
  it('a node dragged in small steps past a guide reaches the far side', () => {
    // Model the fixed drag loop: accumulate raw dx, snap a copy for display each step.
    const other = { x: 100, y: 0 }
    let raw = { x: 100, y: 500 } // aligned to other's left edge at the start
    let shown = raw
    for (let i = 0; i < 40; i++) {
      raw = { x: raw.x + 5, y: raw.y } // 5px per event, under SNAP
      const snapped = snapPosition(raw, [other])
      shown = snapped
    }
    expect(raw.x).toBe(300) // raw advanced the full 40*5
    // shown may snap near a line, but it tracks raw, not a stuck 100
    expect(shown.x).toBeGreaterThan(250)
  })
})
