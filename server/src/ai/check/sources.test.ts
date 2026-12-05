import { describe, expect, it } from 'vitest'
import type { BoardSnapshot, GraphNode } from '../../../../src/shared/types'
import { answerSources, MAX_CITATIONS } from './sources'

const node = (id: string, title: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, clusterId: null, kind: 'concept', title, x: 0, y: 0, ...extra })
const board: BoardSnapshot = {
  clusters: [],
  edges: [],
  nodes: [
    node('atp', 'ATP synthase', { sources: [{ fileId: 'f1', page: 4, kind: 'file' }, { fileId: 'f1', page: 5 }] }),
    node('krebs', 'Krebs cycle', { sources: [{ fileId: 'f1', page: 7, quote: 'The cycle runs in the matrix.' }] }),
    node('glyco', 'Glycolysis'),
    node('note', 'My note', { sources: [{ fileId: 'f2', kind: 'note' }] }),
  ],
}

describe('answerSources', () => {
  it('cites the nodes the answer is about, each followed by its file pages', () => {
    expect(answerSources({ snapshot: board, message: 'explain this', reply: 'It turns the gradient into ATP.', about: ['atp', 'atp'] })).toEqual([
      { kind: 'node', nodeId: 'atp' },
      { kind: 'file', fileId: 'f1', page: 4 },
      { kind: 'file', fileId: 'f1', page: 5 },
    ])
  })

  it('cites a node the question matches only when the answer names it', () => {
    const named = answerSources({ snapshot: board, message: 'where does the krebs cycle run?', reply: 'The Krebs cycle runs in the mitochondrial matrix.', about: [] })
    expect(named).toEqual([
      { kind: 'node', nodeId: 'krebs' },
      { kind: 'file', fileId: 'f1', page: 7, quote: 'The cycle runs in the matrix.' },
    ])
    expect(answerSources({ snapshot: board, message: 'where does the krebs cycle run?', reply: 'In the matrix.', about: [] })).toEqual([])
  })

  it('counts a node as named when the answer uses the part of its title before its brackets', () => {
    const calvin: BoardSnapshot = { clusters: [], edges: [], nodes: [node('c', 'Calvin cycle (light-independent reactions)', { sources: [{ fileId: 'f1', page: 2 }] })] }
    const cited = answerSources({ snapshot: calvin, message: 'What is the Calvin cycle?', reply: 'The Calvin cycle builds sugar from CO2 in the stroma.', about: [] })
    expect(cited).toEqual([
      { kind: 'node', nodeId: 'c' },
      { kind: 'file', fileId: 'f1', page: 2 },
    ])
  })

  it('adds an attached file, leaves out sources that are not files, and is empty for general knowledge', () => {
    expect(answerSources({ snapshot: board, message: 'what is this note?', reply: 'A note.', about: ['note'], fileId: 'f9' })).toEqual([
      { kind: 'node', nodeId: 'note' },
      { kind: 'file', fileId: 'f9' },
    ])
    expect(answerSources({ snapshot: board, message: 'what is entropy?', reply: 'A measure of disorder.', about: [] })).toEqual([])
    expect(answerSources({ snapshot: board, message: 'hi', reply: 'Hi.', about: ['gone'] })).toEqual([])
  })

  it('keeps to a few chips', () => {
    const many: BoardSnapshot = { ...board, nodes: Array.from({ length: 6 }, (_, i) => node(`n${i}`, `Node ${i}`, { sources: [{ fileId: 'f1', page: i + 1 }, { fileId: 'f1', page: i + 20 }] })) }
    const out = answerSources({ snapshot: many, message: 'compare', reply: '...', about: many.nodes.map((n) => n.id) })
    expect(out).toHaveLength(MAX_CITATIONS)
  })
})
