import { describe, expect, it } from 'vitest'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { LIMITS } from '../../../src/shared/ops'
import { cleanDraft, markdownToDraft, MAX_IMPORT_DEPTH, MAX_IMPORT_NODES, placeMapDraft, type MapDraft } from './draft'

describe('cleanDraft', () => {
  it('keeps the first of two nodes with the same title and moves their links onto it', () => {
    const draft: MapDraft = {
      groups: [],
      nodes: [{ key: 'a', title: 'Limits' }, { key: 'b', title: ' limits ' }, { key: 'c', title: 'Derivatives' }],
      edges: [{ from: 'b', to: 'c', label: 'prerequisite of' }],
    }
    const { draft: clean, warnings } = cleanDraft(draft)
    expect(clean.nodes.map((n) => n.key)).toEqual(['a', 'c'])
    expect(clean.edges).toEqual([{ from: 'a', to: 'c', label: 'prerequisite of' }])
    expect(warnings).toEqual(['Removed 1 duplicate node.'])
  })

  it('drops links to unknown nodes, loops, and repeats', () => {
    const draft: MapDraft = {
      groups: [],
      nodes: [{ key: 'a', title: 'A' }, { key: 'b', title: 'B' }],
      edges: [
        { from: 'a', to: 'b', label: 'used in' },
        { from: 'a', to: 'b', label: 'used in' },
        { from: 'a', to: 'a', label: 'part of' },
        { from: 'a', to: 'zz', label: 'part of' },
      ],
    }
    const { draft: clean, warnings } = cleanDraft(draft)
    expect(clean.edges).toHaveLength(1)
    expect(warnings).toEqual(['Removed 3 links that repeated or pointed at nothing.'])
  })
})

describe('markdownToDraft', () => {
  /** Each edge as [child title, parent title]. */
  const links = (md: string) => {
    const { nodes, edges } = markdownToDraft(md).draft
    const title = (key: string) => nodes.find((n) => n.key === key)?.title
    return edges.map((e) => [title(e.from), title(e.to), e.label])
  }

  it('turns headings into boxes and bullets into nodes, skipping headings with no bullets', () => {
    const { draft, warnings } = markdownToDraft('# Empty\n# Cells\n- Nucleus\n* Membrane\n2) Ribosome\nplain text')
    expect(draft.groups.map((g) => g.name)).toEqual(['Cells'])
    expect(draft.nodes.map((n) => n.title)).toEqual(['Nucleus', 'Membrane', 'Ribosome'])
    expect(draft.edges).toEqual([])
    expect(warnings).toEqual([])
  })

  it('puts bullets before any heading in an Imported box', () => {
    expect(markdownToDraft('- Loose idea').draft.groups).toEqual([{ key: 'g1', name: 'Imported' }])
  })

  it('finds nothing in empty input, whitespace, plain paragraphs, or headings alone', () => {
    for (const md of ['', '  \n\t\n', 'Just a sentence.\n\nAnother paragraph.', '# Course\n## Week 1']) {
      expect(markdownToDraft(md)).toEqual({ draft: { groups: [], nodes: [], edges: [] }, warnings: [] })
    }
  })

  it('links a nested bullet to its parent with part of, whatever the indent style', () => {
    const expected = [
      ['B', 'A', 'part of'],
      ['C', 'B', 'part of'],
    ]
    expect(links('- A\n  - B\n    - C\n- D')).toEqual(expected)
    expect(links('- A\n    - B\n        - C\n- D')).toEqual(expected)
    expect(links('- A\n\t- B\n\t\t- C\n- D')).toEqual(expected)
    expect(links('1. A\n   - B\n      1) C\n2. D')).toEqual(expected)
  })

  it(`keeps bullets deeper than ${MAX_IMPORT_DEPTH} levels as a list in their nearest node`, () => {
    const md = ['# Deep', ...[1, 2, 3, 4, 5, 6].map((i) => `${'  '.repeat(i - 1)}- Level ${i}`), '  - Back up'].join('\n')
    const { draft } = markdownToDraft(md)
    expect(draft.nodes.map((n) => n.title)).toEqual(['Level 1', 'Level 2', 'Level 3', 'Back up'])
    expect(draft.nodes[2].content).toBe('- Level 4\n  - Level 5\n    - Level 6')
    expect(links(md)).toEqual([
      ['Level 2', 'Level 1', 'part of'],
      ['Level 3', 'Level 2', 'part of'],
      ['Back up', 'Level 1', 'part of'],
    ])
  })

  it('keeps duplicate headings as separate boxes and does not merge repeated bullets', () => {
    const { draft } = markdownToDraft('# Notes\n- Examples\n# Notes\n- Examples')
    expect(draft.groups).toEqual([
      { key: 'g1', name: 'Notes' },
      { key: 'g2', name: 'Notes' },
    ])
    expect(draft.nodes.map((n) => [n.title, n.group])).toEqual([
      ['Examples', 'g1'],
      ['Examples', 'g2'],
    ])
  })

  it('skips code blocks and rules, and keeps titles as plain text', () => {
    const md = ['## Week 1 ##', '```js', '- not a node', '```', '* * *', '- [x] **Read** [chapter 2](https://example.com/ch2)', '- `ATP` synthase', '-no space', '- ', '#hashtag'].join('\n')
    const { draft } = markdownToDraft(md)
    expect(draft.groups.map((g) => g.name)).toEqual(['Week 1'])
    expect(draft.nodes.map((n) => n.title)).toEqual(['Read chapter 2', 'ATP synthase'])
  })

  it('clips long titles and warns when the outline is cut at the node limit', () => {
    const md = [`- ${'x'.repeat(500)}`, ...Array.from({ length: MAX_IMPORT_NODES + 4 }, (_, i) => `- Point ${i + 1}`)].join('\n')
    const { draft, warnings } = markdownToDraft(md)
    expect(draft.nodes).toHaveLength(MAX_IMPORT_NODES)
    expect(draft.nodes[0].title).toHaveLength(LIMITS.maxTitleLength)
    expect(warnings).toEqual([`The import stops at ${MAX_IMPORT_NODES} nodes, so the last 5 bullet points were left out.`])
  })
})

describe('placeMapDraft', () => {
  const W = 210
  const H = 92
  const inside = (p: { x: number; y: number }, b: { x: number; y: number; w: number; h: number }) => p.x >= b.x && p.y >= b.y && p.x + W <= b.x + b.w && p.y + H <= b.y + b.h
  const apart = (a: { x: number; y: number }, b: { x: number; y: number }) => a.x + W <= b.x || b.x + W <= a.x || a.y + H <= b.y || b.y + H <= a.y

  it('gives every node a final id and a position, and never reuses model keys as ids', async () => {
    let n = 0
    const ops = await placeMapDraft(
      { groups: [{ key: 'g', name: 'Box' }], nodes: [{ key: 'k1', title: 'One', group: 'g' }, { key: 'k2', title: 'Two', group: 'missing' }], edges: [{ from: 'k1', to: 'k2', label: 'used in' }] },
      { snapshot: sampleBoard, newId: (p) => `${p}-${++n}` },
    )
    expect(ops.map((o) => o.op)).toEqual(['add_cluster', 'add_node', 'add_node', 'add_edge'])
    expect(ops[3]).toMatchObject({ from: 'n-2', to: 'n-3' })
    for (const o of ops) if (o.op === 'add_node') expect(o.clusterId).toBe('c-1')
  })

  it('starts at the anchor when given one', async () => {
    const ops = await placeMapDraft({ groups: [], nodes: [{ key: 'k', title: 'T' }], edges: [] }, { snapshot: sampleBoard, newId: (p) => p, anchor: { x: 5, y: 7 } })
    expect(ops[0]).toMatchObject({ op: 'add_cluster', name: 'Generated map', x: 5, y: 7 })
  })

  it('lays boxes out with layoutBoard: cards inside their box, nothing overlapping, wholes above their parts', async () => {
    let n = 0
    const { draft } = markdownToDraft('# Cells\n- Organelles\n  - Nucleus\n  - Ribosome\n- Membrane\n# Energy\n- ATP\n  - ATP synthase')
    const ops = await placeMapDraft(draft, { snapshot: sampleBoard, newId: (p) => `${p}-${++n}` })
    const boxes = new Map(ops.flatMap((o) => (o.op === 'add_cluster' ? [[o.id, o] as const] : [])))
    const cards = new Map(ops.flatMap((o) => (o.op === 'add_node' ? [[o.id, o] as const] : [])))

    expect([...boxes.values()].map((b) => b.name)).toEqual(['Cells', 'Energy'])
    for (const c of cards.values()) expect(inside(c, boxes.get(c.clusterId!)!)).toBe(true)
    const list = [...cards.values()]
    list.forEach((a, i) => list.slice(i + 1).forEach((b) => expect(apart(a, b)).toBe(true)))
    for (const e of ops) if (e.op === 'add_edge') expect(cards.get(e.to)!.y).toBeLessThan(cards.get(e.from)!.y)
    // To the right of the existing map, which ends at x = 1800.
    for (const b of boxes.values()) expect(b.x).toBeGreaterThanOrEqual(2000)
  })

  it('puts nodes for an existing box just below it, without new boxes', async () => {
    const box = sampleBoard.clusters[1]
    let n = 0
    const ops = await placeMapDraft({ groups: [], nodes: [{ key: 'a', title: 'A' }, { key: 'b', title: 'B' }], edges: [] }, { snapshot: sampleBoard, newId: (p) => `${p}-${++n}`, targetClusterId: box.id })
    expect(ops.every((o) => o.op === 'add_node' && o.clusterId === box.id && o.y >= box.y + box.h && o.x >= box.x)).toBe(true)
  })
})
