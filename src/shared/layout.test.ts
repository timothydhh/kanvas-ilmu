import { describe, expect, it } from 'vitest'
import { demoBoard } from './fixtures/demoBoard'
import { layoutBoard, layoutOps, type Rect } from './layout'
import { applyOps } from './ops'

const W = 210
const H = 92

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const card = (p: { x: number; y: number }): Rect => ({ ...p, w: W, h: H })

const chain = {
  clusters: [{ id: 'c1' }],
  nodes: [
    { id: 'a', clusterId: 'c1' },
    { id: 'b', clusterId: 'c1' },
    { id: 'c', clusterId: 'c1' },
  ],
  edges: [
    { from: 'a', to: 'b' },
    { from: 'b', to: 'c' },
  ],
}

describe('layoutBoard', () => {
  it('gives the same positions for the same input', async () => {
    expect(await layoutBoard(demoBoard)).toEqual(await layoutBoard(demoBoard))
  })

  it('places every node and box with no overlaps, nodes inside their box', async () => {
    const layout = await layoutBoard(demoBoard)
    expect(layout.nodes.size).toBe(demoBoard.nodes.length)
    expect(layout.clusters.size).toBe(demoBoard.clusters.length)

    const boxes = [...layout.clusters.values()]
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(overlaps(a, b)).toBe(false)))

    const cards = demoBoard.nodes.map((n) => ({ n, r: card(layout.nodes.get(n.id)!) }))
    cards.forEach((a, i) => cards.slice(i + 1).forEach((b) => expect(overlaps(a.r, b.r)).toBe(false)))

    for (const { n, r } of cards) {
      const box = n.clusterId === null ? undefined : layout.clusters.get(n.clusterId)
      if (box) {
        expect(r.x).toBeGreaterThanOrEqual(box.x)
        expect(r.y).toBeGreaterThanOrEqual(box.y)
        expect(r.x + r.w).toBeLessThanOrEqual(box.x + box.w)
        expect(r.y + r.h).toBeLessThanOrEqual(box.y + box.h)
      } else {
        boxes.forEach((b) => expect(overlaps(r, b)).toBe(false))
      }
    }
  })

  it("keeps a resized card's own size, so its box grows around it and nothing overlaps it (C5)", async () => {
    const input = {
      clusters: [{ id: 'c1' }],
      nodes: [
        { id: 'big', clusterId: 'c1', w: 600, h: 400 },
        { id: 'small', clusterId: 'c1' },
        { id: 'wide', clusterId: null, w: 900, h: 120 },
        { id: 'plain', clusterId: null },
      ],
      edges: [{ from: 'big', to: 'small' }],
    }
    const layout = await layoutBoard(input)
    const rects = input.nodes.map((n) => ({ ...layout.nodes.get(n.id)!, w: n.w ?? W, h: n.h ?? H }))
    rects.forEach((a, i) => rects.slice(i + 1).forEach((b) => expect(overlaps(a, b)).toBe(false)))
    const box = layout.clusters.get('c1')!
    const [big, , wide, plain] = rects
    expect(big.x + big.w).toBeLessThanOrEqual(box.x + box.w)
    expect(big.y + big.h).toBeLessThanOrEqual(box.y + box.h)
    for (const r of [wide, plain]) expect(overlaps(r, box)).toBe(false)
  })

  it('lays a prerequisite chain out top to bottom', async () => {
    const { nodes } = await layoutBoard(chain)
    expect(nodes.get('a')!.y).toBeLessThan(nodes.get('b')!.y)
    expect(nodes.get('b')!.y).toBeLessThan(nodes.get('c')!.y)
  })

  it('puts the whole above its parts and examples, whichever way the edges point', async () => {
    const { nodes } = await layoutBoard({
      clusters: [{ id: 'c1' }],
      nodes: ['whole', 'part', 'example', 'next'].map((id) => ({ id, clusterId: 'c1' })),
      edges: [
        { from: 'part', to: 'whole', label: 'part of' },
        { from: 'example', to: 'whole', label: 'example of' },
        { from: 'part', to: 'next', label: 'prerequisite of' },
      ],
    })
    const y = (id: string) => nodes.get(id)!.y
    expect(y('whole')).toBeLessThan(y('part'))
    expect(y('whole')).toBeLessThan(y('example'))
    expect(y('part')).toBeLessThan(y('next'))
  })

  it('starts the packed result at the origin', async () => {
    const { clusters } = await layoutBoard(chain, { origin: { x: 500, y: 300 } })
    expect(clusters.get('c1')).toMatchObject({ x: 500, y: 300 })
  })

  it('gives an empty box room for one card', async () => {
    const box = (await layoutBoard({ clusters: [{ id: 'c1' }], nodes: [], edges: [] })).clusters.get('c1')!
    expect(box.w).toBeGreaterThan(W)
    expect(box.h).toBeGreaterThan(H)
  })

  it('places a node whose box is missing as a loose node', async () => {
    const { nodes } = await layoutBoard({ clusters: [], nodes: [{ id: 'a', clusterId: 'gone' }], edges: [] })
    expect(nodes.has('a')).toBe(true)
  })

  it('handles an empty board', async () => {
    const layout = await layoutBoard({ clusters: [], nodes: [], edges: [] })
    expect(layout.nodes.size).toBe(0)
    expect(layout.clusters.size).toBe(0)
  })
})

describe('layoutOps', () => {
  it('moves nodes only through move_nodes, and returns nothing once the board matches', async () => {
    const layout = await layoutBoard(demoBoard)
    const ops = layoutOps(demoBoard, layout)
    expect(new Set(ops.map((o) => o.op))).toEqual(new Set(['update_cluster', 'move_nodes']))
    expect(ops.filter((o) => o.op === 'move_nodes')).toHaveLength(1)

    const moved = applyOps(demoBoard, ops)
    for (const n of moved.nodes) expect(layout.nodes.get(n.id)).toEqual({ x: n.x, y: n.y })
    expect(layoutOps(moved, layout)).toEqual([])
  })
})
