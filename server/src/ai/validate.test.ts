import { describe, expect, it } from 'vitest'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { checkBatch, LIMITS, OP_SCHEMA_VERSION, type OpBatch } from '../../../src/shared/ops'
import type { BoardSnapshot, GraphEdge, GraphNode } from '../../../src/shared/types'
import { DRAFT_EDGE_LABELS, MAX_DRAFT_NODES, MapDraftSchema, placeMapDraft, type MapDraft } from './draft'
import { repairDraft } from './validate'

type Label = MapDraft['edges'][number]['label']

/** Runs a draft through the same steps as runJob: schema, repair, placement, checkBatch. */
async function propose(raw: unknown, snapshot: BoardSnapshot = sampleBoard, targetClusterId?: string) {
  const repaired = repairDraft(MapDraftSchema.parse(raw), { snapshot, targetClusterId })
  let n = 0
  const ops = await placeMapDraft(repaired.draft, { snapshot, newId: (p) => `${p}-${++n}`, targetClusterId, existing: repaired.existing })
  const batch: OpBatch = { batchId: 'b', schemaVersion: OP_SCHEMA_VERSION, boardId: 'x', author: { type: 'ai', id: 'j' }, ops, state: 'proposed', baseVersion: 0, createdAt: '2026-12-03T00:00:00Z' }
  return { ...repaired, ops, check: checkBatch(snapshot, batch) }
}

/** Each kept edge as "from-title label to-title", with board cards shown by their title too. */
function links(r: Awaited<ReturnType<typeof propose>>, snapshot: BoardSnapshot = sampleBoard) {
  const title = (key: string) => r.draft.nodes.find((n) => n.key === key)?.title ?? snapshot.nodes.find((n) => n.id === r.existing.get(key))?.title
  return r.draft.edges.map((e) => `${title(e.from)} ${e.label} ${title(e.to)}`)
}

const nodes = (...titles: string[]) => titles.map((title, i) => ({ key: `k${i + 1}`, title }))

describe('repairDraft: nodes', () => {
  it('keeps the first of two nodes with the same title and moves their links onto it', async () => {
    const r = await propose({ groups: [], nodes: nodes('Limits', ' limits ', 'Derivatives'), edges: [{ from: 'k2', to: 'k3', label: 'prerequisite of' }] })
    expect(r.draft.nodes.map((n) => n.key)).toEqual(['k1', 'k3'])
    expect(r.draft.edges).toEqual([{ from: 'k1', to: 'k3', label: 'prerequisite of' }])
    expect(r.warnings).toEqual(['Removed 1 duplicate node.'])
    expect(r.check.ok).toBe(true)
  })

  it('treats a repeated key as a duplicate and keeps the first group of a repeated group key', async () => {
    const r = await propose({
      groups: [{ key: 'g', name: 'One' }, { key: 'g', name: 'Two' }],
      nodes: [{ key: 'k', title: 'A', group: 'g' }, { key: 'k', title: 'B', group: 'g' }],
      edges: [],
    })
    expect(r.draft.groups).toEqual([{ key: 'g', name: 'One' }])
    expect(r.ops.map((o) => o.op)).toEqual(['add_cluster', 'add_node'])
    expect(r.warnings).toEqual(['Removed 1 duplicate node.'])
  })

  it('reuses a card already in the target box instead of adding a copy, and links to it', async () => {
    const r = await propose({ groups: [], nodes: nodes('node A', 'Fresh'), edges: [{ from: 'k1', to: 'k2', label: 'used in' }] }, sampleBoard, 'c1')
    expect(r.draft.nodes.map((n) => n.title)).toEqual(['Fresh'])
    expect(r.existing).toEqual(new Map([['k1', 'a']]))
    expect(r.ops.find((o) => o.op === 'add_edge')).toMatchObject({ from: 'a', label: 'used in' })
    expect(r.warnings).toEqual(['1 node was already in this box, so the proposal links to the existing card instead.'])
    expect(r.check.ok).toBe(true)
  })

  it('does not reuse cards from other boxes, or when there is no target box', async () => {
    expect((await propose({ groups: [], nodes: nodes('Node c'), edges: [] }, sampleBoard, 'c1')).existing.size).toBe(0)
    expect((await propose({ groups: [], nodes: nodes('Node a'), edges: [] })).existing.size).toBe(0)
  })

  it('leaves out nodes past the board limit', async () => {
    const full: BoardSnapshot = { clusters: [], nodes: Array.from({ length: LIMITS.maxNodesPerBoard - 3 }, (_, i) => looseNode(`x${i}`)), edges: [] }
    const r = await propose({ groups: [], nodes: nodes('A', 'B', 'C', 'D', 'E'), edges: [{ from: 'k1', to: 'k5', label: 'used in' }] }, full)
    expect(r.draft.nodes.map((n) => n.title)).toEqual(['A', 'B', 'C'])
    expect(r.warnings).toEqual([`The board is near its ${LIMITS.maxNodesPerBoard}-node limit, so 2 nodes were left out.`, 'Removed 1 link that repeated or pointed at nothing.'])
    expect(r.check.ok).toBe(true)
  })

  it('clamps text to the limits checkBatch enforces and puts titles on one line', () => {
    const draft = { groups: [{ key: 'g', name: 'Box\n\tname' }], nodes: [{ key: 'k', title: 'Two\nlines', takeaway: 'x'.repeat(LIMITS.maxTakeawayLength), group: 'g' }], edges: [] }
    const r = repairDraft(MapDraftSchema.parse(draft), { snapshot: sampleBoard })
    expect(r.draft.groups[0].name).toBe('Box name')
    expect(r.draft.nodes[0]).toMatchObject({ title: 'Two lines' })
    expect(r.draft.nodes[0].takeaway).toHaveLength(LIMITS.maxTakeawayLength)
  })
})

describe('repairDraft: links', () => {
  it('drops links to unknown nodes, loops onto one node, and repeats', async () => {
    const r = await propose({
      groups: [],
      nodes: nodes('A', 'B'),
      edges: [
        { from: 'k1', to: 'k2', label: 'used in' },
        { from: 'k1', to: 'k2', label: 'used in' },
        { from: 'k1', to: 'k1', label: 'part of' },
        { from: 'k1', to: 'zz', label: 'part of' },
      ],
    })
    expect(r.draft.edges).toHaveLength(1)
    expect(r.warnings).toEqual(['Removed 3 links that repeated or pointed at nothing.'])
  })

  it('drops labels the model is not offered, even if a draft gets past the schema with one', () => {
    for (const label of ['blocks', 'custom', 'causes']) {
      const draft = { groups: [], nodes: nodes('A', 'B'), edges: [{ from: 'k1', to: 'k2', label: label as Label }] }
      const r = repairDraft(draft, { snapshot: sampleBoard })
      expect(r.draft.edges).toEqual([])
      expect(r.warnings).toEqual(['Removed 1 link with a label the map does not use.'])
    }
  })

  it('reads `contrasts with` both ways, so the reverse link is a repeat', async () => {
    const r = await propose({ groups: [], nodes: nodes('A', 'B'), edges: [{ from: 'k1', to: 'k2', label: 'contrasts with' }, { from: 'k2', to: 'k1', label: 'contrasts with' }] })
    expect(links(r)).toEqual(['A contrasts with B'])
  })

  it('drops a link the board already has between two reused cards', async () => {
    const r = await propose({ groups: [], nodes: nodes('Node a', 'Node b', 'New'), edges: [{ from: 'k1', to: 'k2', label: 'prerequisite of' }, { from: 'k2', to: 'k3', label: 'used in' }] }, sampleBoard, 'c1')
    expect(links(r)).toEqual(['Node b used in New'])
    expect(r.warnings).toContain('Removed 1 link already on the board.')
    expect(r.check.ok).toBe(true)
  })

  it.each([2, 3, 4, 5, 6])('breaks a prerequisite loop of %i by dropping the link that closes it', async (length) => {
    const titles = Array.from({ length }, (_, i) => `T${i + 1}`)
    const edges = titles.map((_, i) => ({ from: `k${i + 1}`, to: `k${((i + 1) % length) + 1}`, label: 'prerequisite of' as const }))
    const r = await propose({ groups: [], nodes: nodes(...titles), edges })
    expect(r.draft.edges).toEqual(edges.slice(0, -1))
    expect(r.warnings).toEqual(['Removed 1 link that would have made a loop, such as A before B before A.'])
    expect(r.check.ok).toBe(true)
  })

  it('breaks a loop that only closes through links already on the board', async () => {
    // The board has a before b. Reusing both cards, "b before New before a" would close a loop.
    const r = await propose(
      { groups: [], nodes: nodes('Node b', 'New', 'Node a'), edges: [{ from: 'k1', to: 'k2', label: 'prerequisite of' }, { from: 'k2', to: 'k3', label: 'prerequisite of' }] },
      sampleBoard,
      'c1',
    )
    expect(links(r)).toEqual(['Node b prerequisite of New'])
    expect(r.warnings).toContain('Removed 1 link that would have made a loop, such as A before B before A.')
    expect(r.check.ok).toBe(true)
  })

  it('turns each parent into a part of link, before the edges, and breaks parent loops', async () => {
    const r = await propose({
      groups: [],
      nodes: [
        { key: 'cell', title: 'Cell' },
        { key: 'nucleus', title: 'Nucleus', parent: 'cell' },
        { key: 'dna', title: 'DNA', parent: 'nucleus' },
        { key: 'lost', title: 'Lost', parent: 'nowhere' },
        { key: 'self', title: 'Self', parent: 'self' },
      ],
      edges: [
        { from: 'cell', to: 'dna', label: 'part of' },
        { from: 'nucleus', to: 'cell', label: 'part of' },
      ],
    })
    expect(links(r)).toEqual(['Nucleus part of Cell', 'DNA part of Nucleus'])
    expect(r.draft.nodes.every((n) => !('parent' in n))).toBe(true)
    expect(r.warnings).toEqual(['Removed 3 links that repeated or pointed at nothing.', 'Removed 1 link that would have made a loop, such as A before B before A.'])
    expect(r.check.ok).toBe(true)
  })
})

/** Small seeded generator, so a failing case can be replayed. */
function random(seed: number) {
  let s = seed >>> 0
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1))
  const pick = <T,>(list: readonly T[]) => list[int(0, list.length - 1)]
  return { next, int, pick }
}

const looseNode = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, clusterId: null, kind: 'concept', title: `Loose ${id}`, x: 0, y: 0, ...extra })

const POOL = ['Limits', 'Derivatives', 'Chain rule', 'Integrals', 'Series', 'Vectors', 'Matrices', 'Eigenvalues', 'Proofs', 'Sets', 'Functions', 'Graphs']

/** A box `h` whose cards share titles with POOL and are chained by prerequisites, part of and contrasts with links. */
function hostileBoard(): BoardSnapshot {
  const cards = POOL.slice(0, 8).map((title, i) => ({ id: `h${i}`, clusterId: 'h', kind: 'concept' as const, title, x: 100 + i * 10, y: 100 }))
  const edges: GraphEdge[] = cards.slice(1).map((c, i) => ({ id: `he${i}`, from: cards[i].id, to: c.id, label: 'prerequisite of' }))
  edges.push({ id: 'hp1', from: 'h2', to: 'h0', label: 'part of' }, { id: 'hp2', from: 'h3', to: 'h2', label: 'part of' }, { id: 'hc1', from: 'h4', to: 'h5', label: 'contrasts with' })
  return {
    clusters: [...sampleBoard.clusters, { id: 'h', name: 'Calculus', theme: 'teal', x: 0, y: 800, w: 900, h: 600 }],
    nodes: [...sampleBoard.nodes, ...cards, looseNode('other', { title: 'Series' })],
    edges: [...sampleBoard.edges, ...edges],
  }
}

/** A schema-valid draft built to break things: repeated titles and keys, unknown keys, self links, loops and dense links. */
function hostileDraft(seed: number): unknown {
  const r = random(seed)
  const keys = Array.from({ length: 46 }, (_, i) => `k${i}`)
  const groupKeys = ['g1', 'g2', 'g3']
  const variant = (t: string) => r.pick([t, t.toUpperCase(), ` ${t.toLowerCase()}  `, t.replace(' ', '   ')])
  const title = () => (r.next() < 0.6 ? variant(r.pick(POOL)) : `Fresh ${r.int(0, 30)}`)
  return {
    groups: Array.from({ length: r.int(0, 5) }, () => ({ key: r.pick(groupKeys), name: `Box ${r.int(0, 9)}` })),
    nodes: Array.from({ length: r.int(1, MAX_DRAFT_NODES) }, () => ({
      key: r.pick(keys),
      title: title(),
      ...(r.next() < 0.5 ? { takeaway: `Takeaway ${r.int(0, 99)}` } : {}),
      ...(r.next() < 0.8 ? { group: r.pick([...groupKeys, 'missing']) } : {}),
      ...(r.next() < 0.4 ? { parent: r.pick(keys) } : {}),
    })),
    edges: Array.from({ length: r.int(0, MAX_DRAFT_NODES * 3) }, () => {
      const from = r.pick(keys)
      return { from, to: r.next() < 0.05 ? from : r.pick(keys), label: r.next() < 0.5 ? 'prerequisite of' : r.pick(DRAFT_EDGE_LABELS) }
    }),
  }
}

describe('repairDraft: any schema-valid draft gives a batch that passes checkBatch', () => {
  const board = hostileBoard()

  it.each([
    ['next to the sample board', sampleBoard, undefined],
    ['into a box whose cards share titles and links with the draft', board, 'h'],
    ['next to that box', board, undefined],
  ] as const)('%s', async (_, snapshot, target) => {
    let usable = 0
    for (let seed = 1; seed <= 60; seed++) {
      const r = await propose(hostileDraft(seed), snapshot, target)
      if (!r.draft.nodes.length) continue // runJob retries these, it never places them
      usable++
      expect(r.check.ok ? [] : r.check.errors, `seed ${seed}`).toEqual([])
    }
    expect(usable).toBeGreaterThan(50)
  })

  it('handles 40 nodes with 120 prerequisite links', async () => {
    const r = random(7)
    const titles = Array.from({ length: MAX_DRAFT_NODES }, (_, i) => `Concept ${i}`)
    const edges = Array.from({ length: MAX_DRAFT_NODES * 3 }, () => ({ from: `k${r.int(1, 40)}`, to: `k${r.int(1, 40)}`, label: 'prerequisite of' as const }))
    const out = await propose({ groups: [], nodes: nodes(...titles), edges })
    expect(out.draft.nodes).toHaveLength(MAX_DRAFT_NODES)
    expect(out.check.ok ? [] : out.check.errors).toEqual([])
    expect(out.warnings.some((w) => w.includes('loop'))).toBe(true)
  })

  it('gives the same repair for the same draft', () => {
    const draft = MapDraftSchema.parse(hostileDraft(42))
    expect(repairDraft(draft, { snapshot: board, targetClusterId: 'h' })).toEqual(repairDraft(draft, { snapshot: board, targetClusterId: 'h' }))
  })
})
