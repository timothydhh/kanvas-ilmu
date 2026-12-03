import { describe, expect, it } from 'vitest'
import { demoBoard } from '../../../../src/shared/fixtures/demoBoard'
import type { BoardSnapshot, GraphEdge, GraphNode } from '../../../../src/shared/types'
import { fisikaBoard } from '../eval/fisikaBoard'
import { findAndPoint, parsePathRequest, pointAt, prerequisiteOrder } from './actions'
import type { BoardMatch } from './search'

const node = (id: string, title: string): GraphNode => ({ id, clusterId: null, kind: 'concept', title, x: 0, y: 0 })
const edge = (id: string, from: string, to: string, label: GraphEdge['label'] = 'prerequisite of'): GraphEdge => ({ id, from, to, label })

describe('findAndPoint', () => {
  it('focuses the one clear match', () => {
    const r = findAndPoint(demoBoard, 'where was that thing about attention you mentioned?')
    expect(r).toMatchObject({ status: 'found', action: { kind: 'focus', target: { nodeId: 'n8' } }, choices: [] })
  })

  it('focuses a box by its cluster id', () => {
    expect(findAndPoint(demoBoard, 'the evaluation box').action).toEqual({ kind: 'focus', target: { clusterId: 'c4' } })
  })

  it('says not found, with the words it looked for, when nothing confident matches', () => {
    expect(findAndPoint(demoBoard, 'where are my notes on bayes theorem?')).toEqual({ status: 'not_found', action: null, terms: ['bayes', 'theorem'], closest: [] })
    // One common word on the board is not enough.
    const partial = findAndPoint(fisikaBoard, 'hukum termodinamika kedua')
    expect(partial).toMatchObject({ status: 'not_found', action: null, terms: ['hukum', 'termodinamika', 'kedua'] })
  })

  it('highlights several equally good nodes in prerequisite order when they sit on one chain', () => {
    // f3 is a prerequisite of f6 through f4, though f6 ranks first.
    const r = findAndPoint(fisikaBoard, 'gelombang')
    expect(r.status).toBe('several')
    expect(r.action).toEqual({ kind: 'highlight', nodeIds: ['f3', 'f6'], ordered: true })
    if (r.status === 'several') expect(r.matches.map((m) => m.id)).toEqual(['f3', 'f6'])
  })

  it('highlights several matches without order when they are not on one chain', () => {
    const board: BoardSnapshot = { clusters: [], nodes: [node('a', 'Optics Lab'), node('b', 'Optics Exam')], edges: [] }
    expect(findAndPoint(board, 'optics').action).toEqual({ kind: 'highlight', nodeIds: ['a', 'b'] })
  })

  it('highlights the prerequisite path for "from X to Y", in English and Indonesian', () => {
    expect(findAndPoint(demoBoard, 'Show me the path from tokenization to attention')).toMatchObject({
      status: 'path',
      connected: true,
      action: { kind: 'highlight', nodeIds: ['n1', 'n4', 'n6', 'n7', 'n8'], ordered: true },
    })
    expect(findAndPoint(fisikaBoard, 'jalur dari radiasi benda hitam ke persamaan schrödinger').action).toEqual({
      kind: 'highlight',
      nodeIds: ['f1', 'f2', 'f3', 'f4', 'f6', 'f5'],
      ordered: true,
    })
  })

  it('draws a backwards request in prerequisite order', () => {
    const r = findAndPoint(demoBoard, 'how do I get from attention to one-hot encoding')
    expect(r.action).toEqual({ kind: 'highlight', nodeIds: ['n4', 'n6', 'n7', 'n8'], ordered: true })
  })

  it('shows just the two ends when no prerequisite chain joins them', () => {
    const r = findAndPoint(demoBoard, 'from stop words to BLEU score')
    expect(r).toMatchObject({ status: 'path', connected: false, action: { kind: 'highlight', nodeIds: ['n2', 'n12'] } })
    expect(r.action).not.toHaveProperty('ordered')
  })

  it('names the missing end when only one end of a path is on the board', () => {
    const r = findAndPoint(demoBoard, 'path from tokenization to quantum computing')
    expect(r).toMatchObject({ status: 'not_found', action: null, terms: ['quantum', 'computing'] })
    if (r.status === 'not_found') expect(r.closest.map((m) => m.id)).toEqual(['n1'])
  })

  it('treats "from X to Y" with the same node at both ends as a plain find', () => {
    expect(findAndPoint(demoBoard, 'from tokenization to tokens')).toMatchObject({ status: 'found', action: { target: { nodeId: 'n1' } } })
  })
})

describe('pointAt', () => {
  const m = (id: string, score: number, kind: BoardMatch['kind'] = 'node', coverage = 1): BoardMatch => ({ kind, id, title: id, score, matchedIn: ['title'], coverage })

  it('offers close runners-up as chips without leaving the best match', () => {
    const r = pointAt(demoBoard, [m('n1', 0.9), m('n2', 0.7), m('n3', 0.5)], ['x'])
    expect(r).toMatchObject({ status: 'found', action: { kind: 'focus', target: { nodeId: 'n1' } } })
    if (r.status === 'found') expect(r.choices.map((c) => c.id)).toEqual(['n1', 'n2'])
  })

  it('focuses a box on top even when nodes are close behind', () => {
    const r = pointAt(demoBoard, [m('c4', 0.9, 'cluster'), m('n10', 0.85), m('n11', 0.85)], ['x'])
    expect(r).toMatchObject({ status: 'found', action: { kind: 'focus', target: { clusterId: 'c4' } } })
    if (r.status === 'found') expect(r.choices).toHaveLength(3)
  })

  it('treats a low score or low coverage as not found', () => {
    expect(pointAt(demoBoard, [m('n1', 0.2)], ['x']).status).toBe('not_found')
    expect(pointAt(demoBoard, [m('n1', 0.9, 'node', 0.4)], ['x']).status).toBe('not_found')
    expect(pointAt(demoBoard, [], ['x'])).toEqual({ status: 'not_found', action: null, terms: ['x'], closest: [] })
  })
})

describe('prerequisiteOrder', () => {
  const chain: BoardSnapshot = {
    clusters: [],
    nodes: ['a', 'b', 'c', 'd', 'x'].map((id) => node(id, id)),
    edges: [edge('1', 'a', 'b'), edge('2', 'b', 'c'), edge('3', 'c', 'd', 'blocks'), edge('4', 'a', 'x', 'used in')],
  }

  it('sorts nodes on one chain, direct or indirect, through prerequisite and blocks edges', () => {
    expect(prerequisiteOrder(chain, ['d', 'a', 'c'])).toEqual(['a', 'c', 'd'])
    expect(prerequisiteOrder(chain, ['b', 'a'])).toEqual(['a', 'b'])
  })

  it('is null for nodes off the chain, linked only by other labels, or fewer than two', () => {
    expect(prerequisiteOrder(chain, ['a', 'x'])).toBeNull()
    expect(prerequisiteOrder({ ...chain, edges: [...chain.edges, edge('5', 'a', 'e'), edge('6', 'a', 'f')], nodes: [...chain.nodes, node('e', 'e'), node('f', 'f')] }, ['e', 'f'])).toBeNull()
    expect(prerequisiteOrder(chain, ['a'])).toBeNull()
  })
})

describe('parsePathRequest', () => {
  it('reads the two ends in English and Indonesian, ignoring case and accents', () => {
    expect(parsePathRequest('Show me the path FROM Tokenization TO Attention?')).toEqual({ from: 'tokenization', to: 'attention?' })
    expect(parsePathRequest('urutan dari Model Atom Bohr sampai Konfigurasi Elektron')).toEqual({ from: 'model atom bohr', to: 'konfigurasi elektron' })
    expect(parsePathRequest('jalur dari radiasi ke Schrödinger')).toEqual({ from: 'radiasi', to: 'schrodinger' })
  })

  it('is null for a plain find request', () => {
    expect(parsePathRequest('where is attention')).toBeNull()
    expect(parsePathRequest('materi dari bab 2')).toBeNull()
  })
})
