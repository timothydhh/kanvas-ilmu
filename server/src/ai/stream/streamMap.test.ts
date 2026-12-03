import { describe, expect, it } from 'vitest'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import { checkBatch, LIMITS, OP_SCHEMA_VERSION, type Op, type OpBatch } from '../../../../src/shared/ops'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { FakeModelAdapter, type FakeScript } from '../fakeModel'
import { ModelError, type ModelAdapter, type StreamEnd, type StructuredRequest } from '../model'
import { BoxMapSchema, MAX_STREAM_BOXES, type BoxMap } from './boxes'
import { RowPacker } from './placeBoxes'
import { streamMap, type StreamedMap } from './streamMap'

const request = (signal?: AbortSignal): StructuredRequest<BoxMap> => ({
  task: 'outline_boxes',
  system: 'You turn study material into a concept map.',
  messages: [{ role: 'user', content: 'Topic: Tokenization' }],
  schema: BoxMapSchema,
  signal,
})

const batchOf = (ops: Op[]): OpBatch => ({
  batchId: 'b',
  schemaVersion: OP_SCHEMA_VERSION,
  boardId: 'x',
  author: { type: 'ai', id: 'j' },
  ops,
  state: 'proposed',
  baseVersion: 0,
  createdAt: '2026-12-03T00:00:00Z',
})

/** Runs the stream to its end, checking that every prefix of the ops is a valid proposal. */
async function run(model: ModelAdapter, o: { snapshot?: BoardSnapshot; targetClusterId?: string; signal?: AbortSignal } = {}) {
  const snapshot = o.snapshot ?? sampleBoard
  let n = 0
  const gen = streamMap(model, request(o.signal), { snapshot, newId: (p) => `${p}-${++n}`, targetClusterId: o.targetClusterId })
  const pieces: Op[][] = []
  for (;;) {
    const next = await gen.next()
    if (next.done) {
      const ops = pieces.flat()
      return { pieces, ops, end: next.value as StreamedMap }
    }
    pieces.push(next.value)
    const check = checkBatch(snapshot, batchOf(pieces.flat()))
    expect(check.errors).toEqual([])
  }
}

/** A model that streams `text` as given and ends with `end`. */
function textModel(text: string[], end: Partial<StreamEnd> = {}): ModelAdapter {
  return {
    provider: null,
    model: 'stub',
    generate: () => Promise.reject(new Error('not used')),
    async *streamJson() {
      for (const piece of text) yield piece
      return { usage: { model: 'stub', tokensIn: 1, tokensOut: 1 }, complete: true, ...end }
    },
  }
}

const scripted = (map: unknown) => new FakeModelAdapter({ script: (() => map) as FakeScript, chunkChars: 16 })
const box = (key: string, ...nodes: { key: string; title: string; parent?: string; links?: { to: string; label: string }[] }[]) => ({ key, name: `Box ${key}`, nodes })

const titleOf = (ops: Op[], id: string) => {
  const op = ops.find((o) => o.op === 'add_node' && o.id === id)
  return op && op.op === 'add_node' ? op.title : (sampleBoard.nodes.find((n) => n.id === id)?.title ?? id)
}
const edgesOf = (ops: Op[]) => ops.flatMap((o) => (o.op === 'add_edge' ? [`${titleOf(ops, o.from)} ${o.label} ${titleOf(ops, o.to)}`] : []))

describe('streamMap', () => {
  it('sends each box as soon as it arrives, before the model has finished', async () => {
    const fake = new FakeModelAdapter({ chunkChars: 8 })
    let sent = 0
    const counting: ModelAdapter = {
      provider: null,
      model: 'fake',
      generate: (r) => fake.generate(r),
      async *streamJson(r) {
        const gen = fake.streamJson(r)
        for (;;) {
          const next = await gen.next()
          if (next.done) return next.value
          sent++
          yield next.value
        }
      },
    }
    const { pieces } = await run(counting)
    expect(pieces.map((ops) => ops.map((o) => o.op))).toEqual([
      ['add_cluster', 'add_node', 'add_node', 'add_node', 'add_edge', 'add_edge'],
      // The second box brings its nodes, its own link, and the first box's link that was waiting for k5.
      ['add_cluster', 'add_node', 'add_node', 'add_edge', 'add_edge'],
    ])
    const total = sent
    sent = 0
    let n = 0
    const gen = streamMap(counting, request(), { snapshot: sampleBoard, newId: (p) => `${p}-${++n}` })
    await gen.next()
    expect(sent).toBeLessThan(total)
  })

  it('gives a complete, valid proposal with links across boxes, and reports usage', async () => {
    const { ops, end } = await run(new FakeModelAdapter())
    expect(edgesOf(ops)).toEqual([
      'Overview: Tokenization prerequisite of Key ideas: Tokenization',
      'Key ideas: Tokenization prerequisite of Worked example: Tokenization',
      'Key ideas: Tokenization used in Practice questions: Tokenization',
      'Common pitfalls: Tokenization contrasts with Worked example: Tokenization',
    ])
    expect(end).toMatchObject({ nodes: 5, complete: true, warnings: [], usage: { model: 'fake' } })
    expect([...end.ids.keys()]).toEqual(['k1', 'k2', 'k3', 'k4', 'k5'])
  })

  it('puts every node inside its box and never overlaps boxes', async () => {
    const map = { boxes: [1, 2, 3, 4, 5].map((b) => box(`b${b}`, ...[1, 2, 3].map((i) => ({ key: `n${b}-${i}`, title: `Idea ${b}.${i}` })))) }
    const { ops } = await run(scripted(map))
    const boxes = ops.flatMap((o) => (o.op === 'add_cluster' ? [o] : []))
    expect(boxes).toHaveLength(5)
    for (const o of ops) {
      if (o.op !== 'add_node') continue
      const b = boxes.find((c) => c.id === o.clusterId)!
      expect(o.x).toBeGreaterThanOrEqual(b.x)
      expect(o.y).toBeGreaterThanOrEqual(b.y)
      expect(o.x).toBeLessThan(b.x + b.w)
      expect(o.y).toBeLessThan(b.y + b.h)
    }
    for (const a of boxes) {
      for (const b of boxes) {
        if (a === b) continue
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y
        expect(apart).toBe(true)
      }
    }
    // Right of everything already on the board.
    const right = Math.max(...sampleBoard.clusters.map((c) => c.x + c.w))
    expect(Math.min(...boxes.map((b) => b.x))).toBeGreaterThan(right)
  })

  it('repairs across boxes: a repeated title merges into the first, and links to it follow', async () => {
    const map = {
      boxes: [
        box('a', { key: 'k1', title: 'Limits' }, { key: 'k2', title: 'Derivatives', links: [{ to: 'k4', label: 'used in' }] }),
        box('b', { key: 'k3', title: ' limits ', links: [{ to: 'k2', label: 'prerequisite of' }] }, { key: 'k4', title: 'Integrals' }),
      ],
    }
    const { ops, end } = await run(scripted(map))
    expect(ops.filter((o) => o.op === 'add_node').map((o) => (o.op === 'add_node' ? o.title : ''))).toEqual(['Limits', 'Derivatives', 'Integrals'])
    expect(edgesOf(ops)).toEqual(['Derivatives used in Integrals', 'Limits prerequisite of Derivatives'])
    expect(end.warnings).toEqual(['Removed 1 duplicate node.'])
    expect(end.ids.get('k3')).toBe(end.ids.get('k1'))
  })

  it('drops a link that would close a loop and a link to a node that never comes', async () => {
    const map = {
      boxes: [
        box('a', { key: 'k1', title: 'A', links: [{ to: 'k2', label: 'prerequisite of' }, { to: 'k9', label: 'used in' }] }, { key: 'k2', title: 'B' }),
        box('b', { key: 'k3', title: 'C', parent: 'k1' }, { key: 'k4', title: 'D', links: [{ to: 'k1', label: 'prerequisite of' }] }),
      ],
    }
    const { ops, end } = await run(scripted(map))
    expect(edgesOf(ops)).toEqual(['A prerequisite of B', 'C part of A', 'D prerequisite of A'])
    expect(end.warnings).toEqual(['Removed 1 link that repeated or pointed at nothing.'])

    const loop = { boxes: [box('a', { key: 'k1', title: 'A', links: [{ to: 'k2', label: 'prerequisite of' }] }), box('b', { key: 'k2', title: 'B', links: [{ to: 'k1', label: 'prerequisite of' }] })] }
    const looped = await run(scripted(loop))
    expect(edgesOf(looped.ops)).toEqual(['A prerequisite of B'])
    expect(looped.end.warnings).toEqual(['Removed 1 link that would have made a loop, such as A before B before A.'])
  })

  it('skips a box in the wrong shape and keeps the rest', async () => {
    const map = { boxes: [box('a', { key: 'k1', title: '' }), box('b', { key: 'k2', title: 'Kept' })] }
    const { ops, end } = await run(scripted(map))
    expect(ops.filter((o) => o.op === 'add_node')).toHaveLength(1)
    expect(end.warnings).toEqual(['Left out 1 box the model wrote in the wrong shape.'])
  })

  it(`leaves out boxes past ${MAX_STREAM_BOXES}`, async () => {
    const map = { boxes: Array.from({ length: MAX_STREAM_BOXES + 2 }, (_, i) => box(`b${i}`, { key: `k${i}`, title: `Idea ${i}` })) }
    const { ops, end } = await run(scripted(map))
    expect(ops.filter((o) => o.op === 'add_cluster')).toHaveLength(MAX_STREAM_BOXES)
    expect(end.warnings).toEqual([`Left out 2 boxes past the ${MAX_STREAM_BOXES}-box limit.`])
  })

  it('keeps the boxes that arrived when the answer is cut off, and says so', async () => {
    const whole = JSON.stringify({ boxes: [box('a', { key: 'k1', title: 'First' }), box('b', { key: 'k2', title: 'Second' })] })
    const cut = whole.slice(0, whole.indexOf('"Second"'))
    const { ops, end } = await run(textModel([cut], { complete: false }))
    expect(ops.filter((o) => o.op === 'add_node').map((o) => (o.op === 'add_node' ? o.title : ''))).toEqual(['First'])
    expect(end).toMatchObject({ complete: false, warnings: ["The model's answer was cut off, so the map may be missing its last boxes."] })
  })

  it('throws invalid_output, with usage and nothing sent, when no new node comes out', async () => {
    const yielded: Op[][] = []
    const gen = streamMap(textModel(['{"boxes":[{"key":"a","name":"A","nodes":[{"key":"k1","title":""}]}]}']), request(), { snapshot: sampleBoard, newId: (p) => p })
    const err = await (async () => {
      for (;;) {
        const next = await gen.next()
        if (next.done) return null
        yielded.push(next.value)
      }
    })().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ModelError)
    expect(err).toMatchObject({ code: 'invalid_output', usage: { model: 'stub' } })
    expect(yielded).toEqual([])
  })

  it('holds links between board cards until the proposal has a node of its own', async () => {
    const [a, b] = sampleBoard.nodes.filter((n) => n.clusterId === 'c1')
    const map = {
      boxes: [box('x', { key: 'k1', title: a.title, links: [{ to: 'k2', label: 'contrasts with' }] }, { key: 'k2', title: b.title }), box('y', { key: 'k3', title: 'Fresh' })],
    }
    const { pieces, ops } = await run(scripted(map), { targetClusterId: 'c1' })
    expect(pieces).toHaveLength(1)
    expect(ops.map((o) => o.op)).toEqual(['add_edge', 'add_node'])
    // Into the target box: no new box, and the node sits just below it.
    const c1 = sampleBoard.clusters.find((c) => c.id === 'c1')!
    const node = ops.find((o) => o.op === 'add_node')!
    expect(node).toMatchObject({ clusterId: 'c1' })
    expect(node.op === 'add_node' && node.y).toBeGreaterThanOrEqual(c1.y + c1.h)
  })

  it('works with an adapter that cannot stream, sending the whole map at once', async () => {
    const model = new FakeModelAdapter()
    const plain: ModelAdapter = { provider: null, model: 'fake', generate: (r) => model.generate(r) }
    const { pieces, end } = await run(plain)
    expect(pieces).toHaveLength(2)
    expect(end.nodes).toBe(5)
  })

  it('stops on abort with the boxes already sent still valid', async () => {
    const controller = new AbortController()
    const model = new FakeModelAdapter({ chunkChars: 8, chunkDelayMs: 2 })
    let n = 0
    const gen = streamMap(model, request(controller.signal), { snapshot: sampleBoard, newId: (p) => `${p}-${++n}` })
    const first = await gen.next()
    expect(first.done).toBe(false)
    controller.abort()
    await expect(gen.next()).rejects.toThrow()
    expect(checkBatch(sampleBoard, batchOf(first.value as Op[])).ok).toBe(true)
  })
})

describe('RowPacker', () => {
  it('fills rows left to right, then starts a new row under the tallest box', () => {
    const rows = new RowPacker({ x: 0, y: 0 })
    expect(rows.place(1000, 300)).toEqual({ x: 0, y: 0 })
    expect(rows.place(1000, 500)).toEqual({ x: 1120, y: 0 })
    expect(rows.place(1000, 200)).toEqual({ x: 0, y: 620 })
  })

  it('stays inside the world near its edge', () => {
    const { world } = LIMITS
    const rows = new RowPacker({ x: world.maxX - 10, y: world.maxY - 10 })
    const at = rows.place(800, 400)
    expect(at.x + 800).toBeLessThanOrEqual(world.maxX)
    expect(at.y + 400).toBeLessThanOrEqual(world.maxY)
  })
})
