import { describe, expect, it } from 'vitest'
import { node } from '../../../../src/shared/fixtures/sampleBoard'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { FakeEmbedder } from './fake'
import { relatedByKeywords } from './keywords'
import { relatedNodes, similarNodes } from './related'
import { EmbeddingCache } from './vectors'

// Vectors by title, standing in for a real model: the first axis is "photosynthesis", in any language.
const VECTORS: Record<string, number[]> = {
  Fotosintesis: [1, 0, 0],
  Photosynthesis: [0.95, 0.3, 0],
  Chlorophyll: [0.7, 0.7, 0],
  'Calvin cycle': [0.5, 0.86, 0],
  'Tax law': [0, 0, 1],
  'Light reactions': [0.9, 0.1, 0.4],
  Stomata: [0.8, 0.6, 0],
  'how plants make sugar': [0.9, 0.2, 0.1],
}

const scripted = () => new FakeEmbedder({ dimensions: 3, vectorFor: (text) => VECTORS[text] })

const board: BoardSnapshot = {
  clusters: [{ id: 'c1', name: 'Biologi', theme: 'emerald', x: 0, y: 0, w: 800, h: 600 }],
  nodes: ['Fotosintesis', 'Photosynthesis', 'Chlorophyll', 'Calvin cycle', 'Tax law', 'Light reactions', 'Stomata'].map((title, i) =>
    node(`n${i + 1}`, 'c1', { title }),
  ),
  edges: [
    // Linked both ways round: neither is suggested again.
    { id: 'e1', from: 'n6', to: 'n1', label: 'part of' },
    { id: 'e2', from: 'n1', to: 'n7', label: 'prerequisite of' },
  ],
}

describe('relatedNodes', () => {
  it('ranks other nodes by meaning, without itself, linked nodes or nodes below the floor', async () => {
    const { related, usage } = await relatedNodes(board, 'n1', scripted())
    expect(related.map((r) => r.nodeId)).toEqual(['n2', 'n3', 'n4'])
    expect(related[0].score).toBeCloseTo(0.954, 3)
    expect(related.every((r, i) => i === 0 || r.score <= related[i - 1].score)).toBe(true)
    expect(usage).toMatchObject({ model: 'fake-embedding' })
  })

  it('takes a limit and a floor', async () => {
    expect((await relatedNodes(board, 'n1', scripted(), { limit: 1 })).related.map((r) => r.nodeId)).toEqual(['n2'])
    expect((await relatedNodes(board, 'n1', scripted(), { minSimilarity: 0.9 })).related.map((r) => r.nodeId)).toEqual(['n2'])
  })

  it('embeds the board once and then answers from the cache', async () => {
    const embedder = scripted()
    const cache = new EmbeddingCache()
    await relatedNodes(board, 'n1', embedder, { cache })
    const again = await relatedNodes(board, 'n2', embedder, { cache })
    expect(embedder.calls).toHaveLength(1)
    expect(again.usage).toBeNull()
    expect(again.related[0].nodeId).toBe('n1')
  })

  it('throws for a node that is not on the board', async () => {
    await expect(relatedNodes(board, 'nope', scripted())).rejects.toThrow(/not on the board/)
  })
})

describe('similarNodes', () => {
  it('ranks board nodes against any text, e.g. a concept about to be proposed (LX7)', async () => {
    const { related } = await similarNodes(board, 'how plants make sugar', scripted(), { exclude: ['n2'], limit: 3 })
    expect(related.map((r) => r.nodeId)).toEqual(['n1', 'n6', 'n7'])
  })
})

describe('relatedByKeywords', () => {
  const words: BoardSnapshot = {
    clusters: [],
    nodes: [
      node('k1', null, { title: 'Wave interference', content: 'Two waves overlap and add up.' }),
      node('k2', null, { title: 'Interference patterns', content: 'Bright and dark fringes.' }),
      node('k3', null, { title: 'Tax accounting', content: 'Ledgers and audits.' }),
      node('k4', null, { title: 'Diffraction of waves', content: 'Waves bend around an edge.' }),
      node('k5', null, { title: 'Standing waves', content: 'Nodes and antinodes.' }),
    ],
    edges: [{ id: 'e', from: 'k4', to: 'k1', label: 'example of' }],
  }

  it('ranks nodes that share rare words first and leaves out unrelated and linked ones', () => {
    expect(relatedByKeywords(words, 'k1').map((r) => r.nodeId)).toEqual(['k2'])
    // One common word ("waves") is a weak link: under the default floor, but above nothing in common.
    const related = relatedByKeywords(words, 'k1', { minScore: 0.01 })
    expect(related.map((r) => r.nodeId)).toEqual(['k2', 'k5'])
    expect(related[0].score).toBeGreaterThan(related[1].score)
    expect(related.every((r) => r.score > 0 && r.score <= 1)).toBe(true)
  })

  it('takes a limit, and throws for a node that is not on the board', () => {
    expect(relatedByKeywords(words, 'k1', { limit: 1 })).toHaveLength(1)
    expect(() => relatedByKeywords(words, 'nope')).toThrow(/not on the board/)
  })
})
