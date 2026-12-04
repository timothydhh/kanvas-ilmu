import { describe, expect, it } from 'vitest'
import { demoBoard } from '../../../../src/shared/fixtures/demoBoard'
import type { BoardSnapshot, GraphEdge, GraphNode } from '../../../../src/shared/types'
import { pickNext, studyOrder } from './path'

const ids = (nodes: readonly { id: string }[]) => nodes.map((n) => n.id)
const node = (id: string, clusterId: string | null = null, kind: GraphNode['kind'] = 'concept'): GraphNode => ({ id, clusterId, kind, title: id, x: 0, y: 0 })
const edge = (from: string, label: GraphEdge['label'], to: string): GraphEdge => ({ id: `${from}-${to}`, from, to, label })
const box = (id: string) => ({ id, name: id, theme: 'emerald' as const, x: 0, y: 0, w: 400, h: 300 })

describe('studyOrder (Friend FR7)', () => {
  it('follows prerequisites first, then box order and node order', () => {
    // n4 needs n1, n6 needs n4: the prerequisite chain runs ahead of the other nodes in box 2.
    expect(ids(studyOrder(demoBoard))).toEqual(['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10', 'n11', 'n12'])
  })

  it('puts a prerequisite in a later box before the node that needs it', () => {
    const board: BoardSnapshot = { clusters: [box('A'), box('B')], nodes: [node('a1', 'A'), node('b1', 'B')], edges: [edge('b1', 'prerequisite of', 'a1')] }
    expect(ids(studyOrder(board))).toEqual(['b1', 'a1'])
  })

  it('puts the whole before its parts, and keeps only concepts', () => {
    const board: BoardSnapshot = {
      clusters: [box('A')],
      nodes: [node('detail', 'A'), node('overview', 'A'), node('task', 'A', 'task'), node('loose')],
      edges: [edge('detail', 'part of', 'overview'), edge('task', 'blocks', 'detail')],
    }
    expect(ids(studyOrder(board))).toEqual(['overview', 'detail', 'loose'])
  })

  it('keeps nodes on a loop of mixed links, at the end, in board order', () => {
    const board: BoardSnapshot = { clusters: [], nodes: [node('a'), node('b'), node('c')], edges: [edge('a', 'prerequisite of', 'b'), edge('a', 'part of', 'b')] }
    expect(ids(studyOrder(board))).toEqual(['c', 'a', 'b'])
  })
})

describe('pickNext (Friend FR7)', () => {
  it('starts at the first node on the path when there is no progress', () => {
    expect(pickNext(demoBoard)).toMatchObject({ status: 'pick', node: { id: 'n1' }, reason: 'start', mastery: 'new', understood: 0, total: 12 })
    expect(pickNext(demoBoard, {})).toMatchObject({ node: { id: 'n1' }, reason: 'start' })
  })

  it('picks the first node not started once everything before it is understood, naming what leads into it', () => {
    const progress = { n1: 'mastered', n2: 'mastered', n3: 'mastered' } as const
    expect(pickNext(demoBoard, progress)).toMatchObject({ status: 'pick', node: { id: 'n4' }, reason: 'next', after: { id: 'n1' }, understood: 3 })
  })

  it('continues what the user is learning before anything new, and review comes next', () => {
    expect(pickNext(demoBoard, { n1: 'mastered', n7: 'review', n9: 'learning' })).toMatchObject({ node: { id: 'n9' }, reason: 'continue', mastery: 'learning' })
    expect(pickNext(demoBoard, { n1: 'mastered', n7: 'review' })).toMatchObject({ node: { id: 'n7' }, reason: 'review', mastery: 'review' })
  })

  it('says when everything is understood, or there is nothing to study', () => {
    const all = Object.fromEntries(demoBoard.nodes.map((n) => [n.id, 'mastered' as const]))
    expect(pickNext(demoBoard, all)).toEqual({ status: 'done', total: 12 })
    expect(pickNext({ clusters: [], nodes: [node('t', null, 'task')], edges: [] })).toEqual({ status: 'empty' })
  })

  it('ignores progress for nodes no longer on the board', () => {
    expect(pickNext(demoBoard, { gone: 'learning' })).toMatchObject({ node: { id: 'n1' }, reason: 'start' })
  })
})
