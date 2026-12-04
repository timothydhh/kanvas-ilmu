import { describe, expect, it } from 'vitest'
import { node } from '../../../../src/shared/fixtures/sampleBoard'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { pointAt } from '../friend/actions'
import { searchBoard } from '../friend/search'
import { ModelError } from '../model'
import { FakeEmbedder } from './fake'
import { hybridSearch } from './hybrid'
import { EmbeddingCache } from './vectors'

const board: BoardSnapshot = {
  clusters: [{ id: 'c1', name: 'Biologi', theme: 'emerald', x: 0, y: 0, w: 800, h: 600 }],
  nodes: [
    node('p1', 'c1', { title: 'Fotosintesis', takeaway: 'Tumbuhan mengubah cahaya menjadi gula.' }),
    node('p2', 'c1', { title: 'Photosynthesis quiz' }),
    node('p3', 'c1', { title: 'Plant cells', content: 'Leaves hold many cells; light reaches them in the morning.' }),
    node('p4', 'c1', { title: 'Respirasi sel' }),
  ],
  edges: [],
}

// Stand-ins for a real model. The first axis is "plants turning light into sugar", in any language.
const PHOTO = [1, 0, 0]
const VECTORS: Record<string, number[]> = {
  'Fotosintesis\nTumbuhan mengubah cahaya menjadi gula.': PHOTO,
  'Photosynthesis quiz': [0.6, 0.8, 0],
  'Plant cells\nLeaves hold many cells; light reaches them in the morning.': [0, 1, 0],
  'Respirasi sel': [0, 0.6, 0.8],
  Biologi: [0, 0, 1],
  photosynthesis: PHOTO,
  'how leaves use light': PHOTO,
  'light sugar plants': PHOTO,
}
const scripted = () => new FakeEmbedder({ dimensions: 3, vectorFor: (text) => VECTORS[text] ?? [0, 0, 1] })
const ids = (ms: { id: string }[]) => ms.map((m) => m.id)

describe('hybridSearch', () => {
  it('is the keyword search when embeddings are off', async () => {
    const res = await hybridSearch(board, 'light sugar plants', null)
    expect(res).toMatchObject({ method: 'keywords', usage: null })
    expect(ids(res.matches)).toEqual(ids(searchBoard(board, 'light sugar plants')))
    expect(res.matches.every((m) => m.foundBy === 'keywords' && m.similarity === undefined)).toBe(true)
  })

  it('finds by meaning what words miss: another language, no shared word', async () => {
    const res = await hybridSearch(board, 'how leaves use light', scripted())
    expect(res.method).toBe('hybrid')
    // p3 is only a weak keyword hit ("light" in its content), so matches by meaning rank above it.
    expect(ids(res.matches)).toEqual(['p1', 'p2', 'p3'])
    expect(res.matches[0]).toMatchObject({ foundBy: 'meaning', matchedIn: [], similarity: 1, coverage: 1, score: 0.6 })
    expect(res.usage).toMatchObject({ model: 'fake-embedding' })
    // Find-and-point takes the blended matches as they are, and points at the match by meaning.
    expect(pointAt(board, res.matches, ['leaves', 'light'])).toMatchObject({ status: 'found', match: { id: 'p1' } })
  })

  it('keeps a confident keyword hit first, even below a closer match by meaning', async () => {
    const keyword = searchBoard(board, 'light sugar plants')
    expect(keyword[0]).toMatchObject({ id: 'p3' })
    expect(keyword[0].score).toBeLessThan(0.6)

    const res = await hybridSearch(board, 'light sugar plants', scripted())
    expect(ids(res.matches).slice(0, 2)).toEqual(['p3', 'p1'])
    expect(res.matches[1]).toMatchObject({ foundBy: 'meaning', score: res.matches[0].score })
    expect(res.matches.every((m, i) => i === 0 || m.score <= res.matches[i - 1].score)).toBe(true)
  })

  it('lets meaning lift a keyword hit a little, and marks it found both ways', async () => {
    const res = await hybridSearch(board, 'photosynthesis', scripted())
    const quiz = res.matches.find((m) => m.id === 'p2')!
    const plain = searchBoard(board, 'photosynthesis').find((m) => m.id === 'p2')!
    expect(quiz.foundBy).toBe('both')
    expect(quiz.similarity).toBeCloseTo(0.6, 3)
    expect(quiz.score).toBeGreaterThan(plain.score)
    expect(quiz.score - plain.score).toBeLessThan(0.1)
    expect(res.matches[0].id).toBe('p2')
  })

  it('keeps the keyword order when meaning adds nothing', async () => {
    const flat = new FakeEmbedder({ dimensions: 3, vectorFor: () => [0, 0, 0] })
    const res = await hybridSearch(board, 'sel', flat)
    expect(ids(res.matches)).toEqual(ids(searchBoard(board, 'sel')))
    expect(res.matches.every((m) => m.foundBy === 'keywords')).toBe(true)
  })

  it('honours kinds, limit and the similarity floor', async () => {
    expect(ids((await hybridSearch(board, 'how leaves use light', scripted(), { limit: 1 })).matches)).toEqual(['p1'])
    const boxesOnly = await hybridSearch(board, 'how leaves use light', scripted(), { kinds: ['cluster'] })
    expect(boxesOnly.matches.every((m) => m.kind === 'cluster')).toBe(true)
    // p2 is 0.6 from the query: found by meaning above the default floor, not above 0.7.
    const strict = await hybridSearch(board, 'how leaves use light', scripted(), { minSimilarity: 0.7 })
    expect(ids(strict.matches.filter((m) => m.foundBy === 'meaning'))).toEqual(['p1'])
  })

  it('uses the cache across searches', async () => {
    const embedder = scripted()
    const cache = new EmbeddingCache()
    await hybridSearch(board, 'photosynthesis', embedder, { cache })
    const again = await hybridSearch(board, 'photosynthesis', embedder, { cache })
    expect(embedder.calls).toHaveLength(1)
    expect(again.usage).toBeNull()
  })

  it('falls back to keywords when the provider fails, and says why', async () => {
    const failing = new FakeEmbedder({ fail: () => new ModelError('provider_error', 'down') })
    const res = await hybridSearch(board, 'light sugar plants', failing)
    expect(res.method).toBe('keywords')
    expect(res.fallback).toBeInstanceOf(ModelError)
    expect(ids(res.matches)).toEqual(ids(searchBoard(board, 'light sugar plants')))
  })

  it('lets an abort through', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(hybridSearch(board, 'photosynthesis', scripted(), { signal: controller.signal })).rejects.not.toBeInstanceOf(ModelError)
  })
})
