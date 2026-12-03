import { describe, expect, it } from 'vitest'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { cleanDraft, markdownToDraft, placeMapDraft, type MapDraft } from './draft'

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
  it('turns headings into boxes and bullets into nodes, skipping empty headings', () => {
    const draft = markdownToDraft('# Empty\n# Cells\n- Nucleus\n* Membrane\n2) Ribosome\nplain text')
    expect(draft.groups.map((g) => g.name)).toEqual(['Cells'])
    expect(draft.nodes.map((n) => n.title)).toEqual(['Nucleus', 'Membrane', 'Ribosome'])
    expect(draft.edges).toEqual([])
  })

  it('puts bullets before any heading in an Imported box', () => {
    expect(markdownToDraft('- Loose idea').groups).toEqual([{ key: 'g1', name: 'Imported' }])
  })
})

describe('placeMapDraft', () => {
  it('gives every node a final id and a position, and never reuses model keys as ids', () => {
    let n = 0
    const ops = placeMapDraft(
      { groups: [{ key: 'g', name: 'Box' }], nodes: [{ key: 'k1', title: 'One', group: 'g' }, { key: 'k2', title: 'Two', group: 'missing' }], edges: [{ from: 'k1', to: 'k2', label: 'used in' }] },
      { snapshot: sampleBoard, newId: (p) => `${p}-${++n}` },
    )
    expect(ops.map((o) => o.op)).toEqual(['add_cluster', 'add_node', 'add_node', 'add_edge'])
    expect(ops[3]).toMatchObject({ from: 'n-2', to: 'n-3' })
    for (const o of ops) if (o.op === 'add_node') expect(o.clusterId).toBe('c-1')
  })

  it('starts at the anchor when given one', () => {
    const ops = placeMapDraft({ groups: [], nodes: [{ key: 'k', title: 'T' }], edges: [] }, { snapshot: sampleBoard, newId: (p) => p, anchor: { x: 5, y: 7 } })
    expect(ops[0]).toMatchObject({ op: 'add_cluster', name: 'Generated map', x: 5, y: 7 })
  })
})
