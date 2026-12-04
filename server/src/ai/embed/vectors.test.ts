import { describe, expect, it } from 'vitest'
import { node, sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import { FakeEmbedder } from './fake'
import { boardVectors, clusterText, cosine, embedTexts, EmbeddingCache, nodeText } from './vectors'

const v = (...xs: number[]) => Float32Array.from(xs)

describe('cosine', () => {
  it('is 1 for the same direction, 0 for orthogonal and -1 for opposite', () => {
    expect(cosine(v(1, 2, 3), v(2, 4, 6))).toBeCloseTo(1)
    expect(cosine(v(1, 0), v(0, 5))).toBe(0)
    expect(cosine(v(1, 1), v(-1, -1))).toBeCloseTo(-1)
  })

  it('is 0 against a zero vector (a blank text) and refuses vectors of different lengths', () => {
    expect(cosine(v(0, 0), v(1, 1))).toBe(0)
    expect(() => cosine(v(1), v(1, 2))).toThrow(/length/)
  })
})

describe('nodeText and clusterText', () => {
  it('puts title, type, takeaway and the start of the content on their own lines, without labels', () => {
    const n = node('n', 'c1', { title: 'Fotosintesis', type: 'Process', takeaway: 'Plants turn light into sugar.', content: 'Happens  in\nthe chloroplast.' })
    expect(nodeText(n)).toBe('Fotosintesis\nProcess\nPlants turn light into sugar.\nHappens in the chloroplast.')
    expect(nodeText(node('m', null, { title: 'Only a title' }))).toBe('Only a title')
  })

  it('keeps only the start of long content, cut at a word', () => {
    const text = nodeText(node('n', 'c1', { title: 'T', content: 'word '.repeat(400) }))
    const content = text.split('\n')[1]
    expect(content.length).toBeLessThanOrEqual(503)
    expect(content.endsWith('word...')).toBe(true)
  })

  it('names a box without its list number', () => {
    expect(clusterText({ ...sampleBoard.clusters[0], name: '2. Optika ' })).toBe('Optika')
  })
})

describe('EmbeddingCache', () => {
  it('keys by model, length and text, so another model or length misses', () => {
    const a = EmbeddingCache.key({ model: 'm', dimensions: 4 }, 'x')
    expect(a).toBe(EmbeddingCache.key({ model: 'm', dimensions: 4 }, 'x'))
    expect(a).not.toBe(EmbeddingCache.key({ model: 'm', dimensions: 8 }, 'x'))
    expect(a).not.toBe(EmbeddingCache.key({ model: 'n', dimensions: 4 }, 'x'))
    expect(a).not.toBe(EmbeddingCache.key({ model: 'm', dimensions: 4 }, 'y'))
    expect(a).not.toContain('x')
  })

  it('drops the least recently used vectors past its size', () => {
    // Room for two 4-number vectors (16 bytes each).
    const cache = new EmbeddingCache(32)
    cache.set('a', v(1, 0, 0, 0))
    cache.set('b', v(0, 1, 0, 0))
    expect(cache.get('a')).toBeDefined() // now b is the oldest
    cache.set('c', v(0, 0, 1, 0))
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('a')).toBeDefined()
    expect(cache.get('c')).toBeDefined()
    expect(cache.size).toBe(2)
  })
})

describe('embedTexts', () => {
  it('asks once per distinct text and nothing for texts in the cache', async () => {
    const embedder = new FakeEmbedder()
    const cache = new EmbeddingCache()
    const first = await embedTexts(embedder, ['optics', 'waves', 'optics'], { cache })
    expect(embedder.calls).toEqual([['optics', 'waves']])
    expect(first.vectors[0]).toBe(first.vectors[2])
    expect(first.usage).toMatchObject({ model: 'fake-embedding', tokensOut: 0 })

    const second = await embedTexts(embedder, ['waves', 'heat'], { cache })
    expect(embedder.calls[1]).toEqual(['heat'])
    expect(second.vectors[0]).toBe(first.vectors[1])

    const third = await embedTexts(embedder, ['heat', 'optics'], { cache })
    expect(embedder.calls).toHaveLength(2)
    expect(third.usage).toBeNull()
  })

  it("re-embeds only the nodes whose text changed", async () => {
    const embedder = new FakeEmbedder()
    const cache = new EmbeddingCache()
    await boardVectors(sampleBoard, embedder, { cache })
    expect(embedder.calls[0]).toHaveLength(3)
    const edited = { ...sampleBoard, nodes: sampleBoard.nodes.map((n) => (n.id === 'b' ? { ...n, takeaway: 'new' } : n)) }
    const { nodes, usage } = await boardVectors(edited, embedder, { cache })
    expect(embedder.calls[1]).toEqual(['Node b\nnew'])
    expect(nodes.size).toBe(3)
    expect(usage).not.toBeNull()
  })

  it('embeds boxes and extra texts in the same call', async () => {
    const embedder = new FakeEmbedder()
    const { nodes, clusters, extra } = await boardVectors(sampleBoard, embedder, { clusters: true, extraTexts: ['query'] })
    expect(embedder.calls).toHaveLength(1)
    expect(embedder.calls[0].slice(3)).toEqual(['Basics', 'Advanced', 'query'])
    expect([nodes.size, clusters.size, extra.length]).toEqual([3, 2, 1])
  })
})

describe('FakeEmbedder', () => {
  it('is deterministic, and texts sharing words are closer than texts that share none', async () => {
    const e = new FakeEmbedder()
    const [a, b, c] = (await e.embed(['wave optics interference', 'interference of light waves', 'tax accounting'])).vectors
    expect([...(await new FakeEmbedder().embed(['wave optics interference'])).vectors[0]]).toEqual([...a])
    expect(cosine(a, b)).toBeGreaterThan(cosine(a, c))
    expect(a).toHaveLength(64)
  })

  it('takes fixed vectors for chosen texts and can fail like a provider', async () => {
    const e = new FakeEmbedder({ dimensions: 2, vectorFor: (t) => (t === 'x' ? [1, 0] : undefined) })
    expect([...(await e.embed(['x'])).vectors[0]]).toEqual([1, 0])
    const failing = new FakeEmbedder({ fail: () => new Error('down') })
    await expect(failing.embed(['x'])).rejects.toThrow('down')
  })
})
