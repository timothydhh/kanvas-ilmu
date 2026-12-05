import { describe, expect, it } from 'vitest'
import { demoBoard } from '../../../../src/shared/fixtures/demoBoard'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import type { BoardSnapshot, GraphNode } from '../../../../src/shared/types'
import { fisikaBoard } from '../eval/fisikaBoard'
import { buildSearchIndex, normalizeText, parseQuery, searchBoard, searchIndex, termMatch, titleForms, tokenize, withinOneEdit } from './search'

const ids = (board: BoardSnapshot, query: string, limit = 5) => searchBoard(board, query, { limit }).map((m) => m.id)
const top = (board: BoardSnapshot, query: string) => searchBoard(board, query, { limit: 1 })[0]

describe('normalizeText and tokenize', () => {
  it('folds case, strips diacritics in both Unicode forms, and splits compatibility characters', () => {
    expect(normalizeText('Schrödinger')).toBe('schrodinger')
    expect(normalizeText('Schrödinger')).toBe('schrodinger')
    expect(normalizeText('ÉCOLE Straße Łódź')).toBe('ecole strasse lodz')
    expect(normalizeText('mc²')).toBe('mc2')
    expect(normalizeText("Newton's")).toBe('newtons')
  })

  it('drops stop words in both languages, splits on punctuation, and keeps glued compounds', () => {
    expect(tokenize('The Stemming & Lemmatization of words').words).toEqual(['stemming', 'lemmatization', 'words'])
    expect(tokenize('Partikel dalam Kotak, yang di sini').words).toEqual(['partikel', 'kotak', 'sini'])
    expect(tokenize('TF-IDF and one-hot')).toEqual({ words: ['tf', 'idf', 'one', 'hot'], compounds: ['tfidf', 'onehot'] })
  })

  it('drops request filler from queries but keeps box words as optional terms', () => {
    expect(parseQuery('where was that thing about attention you mentioned?').terms).toEqual(['attention'])
    expect(parseQuery('tolong tunjukkan materi tentang efek fotolistrik').terms).toEqual(['efek', 'fotolistrik'])
    const box = parseQuery('the evaluation box')
    expect(box).toMatchObject({ terms: ['evaluation', 'box'], wantsBox: true })
    expect([...box.optional]).toEqual(['box'])
    // Nothing but filler still searches for what was typed.
    expect(parseQuery('notes').terms).toEqual(['notes'])
    expect(parseQuery('box')).toMatchObject({ terms: ['box'], wantsBox: true })
  })
})

describe('termMatch', () => {
  it('ranks exact over prefix over typo, and needs 5 letters for a typo', () => {
    const exact = termMatch('token', 'token')
    const prefix = termMatch('token', 'tokenization')
    const typo = termMatch('atention', 'attention')
    expect(exact).toBe(1)
    expect(prefix).toBeGreaterThan(typo)
    expect(typo).toBeGreaterThan(0)
    expect(termMatch('cat', 'car')).toBe(0)
    expect(termMatch('to', 'token')).toBe(0) // too short to be a prefix
  })

  it('matches the same stem with different endings, in either language', () => {
    expect(termMatch('lemmatize', 'lemmatization')).toBeGreaterThan(0)
    expect(termMatch('embeddings', 'embedding')).toBeGreaterThan(0)
    expect(termMatch('gelombangnya', 'gelombang')).toBeGreaterThan(0)
    expect(termMatch('relativity', 'relativitas')).toBeGreaterThan(0)
    expect(termMatch('translation', 'transformer')).toBe(0)
  })

  it('withinOneEdit: insert, delete, substitute, or swap neighbors', () => {
    expect(withinOneEdit('atention', 'attention')).toBe(true)
    expect(withinOneEdit('attention', 'atention')).toBe(true)
    expect(withinOneEdit('confution', 'confusion')).toBe(true)
    expect(withinOneEdit('elektorn', 'elektron')).toBe(true)
    expect(withinOneEdit('elkteorn', 'elektron')).toBe(false)
    expect(withinOneEdit('model', 'models!')).toBe(false)
  })
})

describe('searchBoard', () => {
  it('ranks an exact title first and scores it 1', () => {
    const [first, second] = searchBoard(demoBoard, 'Attention')
    expect(first).toMatchObject({ kind: 'node', id: 'n8', title: 'Attention', score: 1, coverage: 1 })
    expect(first.matchedIn[0]).toBe('title')
    // The Transformer node only mentions self-attention in its text.
    expect(second.id).toBe('n9')
    expect(second.score).toBeLessThan(0.6)
  })

  it('weights title over takeaway over content', () => {
    const board: BoardSnapshot = {
      clusters: [],
      edges: [],
      nodes: [
        node('content', 'Alpha', { content: 'Something about gradients here.' }),
        node('takeaway', 'Beta', { takeaway: 'Gradients point uphill.' }),
        node('title', 'Gradients'),
      ],
    }
    expect(ids(board, 'gradients')).toEqual(['title', 'takeaway', 'content'])
  })

  it('prefers the title the query accounts for best', () => {
    const board: BoardSnapshot = { clusters: [], edges: [], nodes: [node('long', 'Transformer Training Tricks'), node('short', 'Transformer')] }
    expect(ids(board, 'transformer')).toEqual(['short', 'long'])
  })

  it('finds titles without diacritics, with them, and in decomposed form', () => {
    for (const q of ['persamaan schrodinger', 'Schrödinger', 'Schrödinger', 'SCHRÖDINGER']) expect(top(fisikaBoard, q)?.id).toBe('f5')
    expect(top(fisikaBoard, 'e = mc2')?.id).toBe('f18')
  })

  it('tolerates one typo in a word of 5 or more letters', () => {
    expect(top(demoBoard, 'tokenizaton')?.id).toBe('n1')
    expect(top(demoBoard, 'embeddigns')?.id).toBe('n6')
    expect(top(fisikaBoard, 'konfigurasi elektorn')?.id).toBe('f13')
    // Two typos is too far.
    expect(searchBoard(demoBoard, 'tkenizaton')).toEqual([])
  })

  it('returns nothing for an empty query, stop words only, or words not on the board', () => {
    expect(searchBoard(demoBoard, '')).toEqual([])
    expect(searchBoard(demoBoard, '   ?!  ')).toEqual([])
    expect(searchBoard(demoBoard, 'the of and')).toEqual([])
    expect(searchBoard(demoBoard, 'photosynthesis')).toEqual([])
    expect(searchBoard(demoBoard, 'Attention', { limit: 0 })).toEqual([])
  })

  it('matches box names as boxes, and prefers a box when the query names one', () => {
    expect(top(demoBoard, 'evaluation')).toMatchObject({ kind: 'cluster', id: 'c4', title: '4. Evaluation', matchedIn: ['name'] })
    expect(top(sampleBoard, 'advanced box')).toMatchObject({ kind: 'cluster', id: 'c2' })
    expect(top(fisikaBoard, 'kotak struktur atom')).toMatchObject({ kind: 'cluster', id: 'k3' })
    // "Kotak" is also a title word: a box word in the query never hides a node that has it.
    expect(top(fisikaBoard, 'partikel dalam kotak')).toMatchObject({ kind: 'node', id: 'f8', score: 1 })
    // Nodes get a small boost from their box's name, so "bleu evaluation" is the BLEU node, not the box.
    expect(top(demoBoard, 'bleu evaluation')).toMatchObject({ kind: 'node', id: 'n12' })
  })

  it('filters by kind and respects the limit', () => {
    expect(searchBoard(demoBoard, 'evaluation', { kinds: ['node'] }).every((m) => m.kind === 'node')).toBe(true)
    expect(searchBoard(demoBoard, 'evaluation', { kinds: ['cluster'] }).map((m) => m.id)).toEqual(['c4'])
    expect(searchBoard(demoBoard, 'word', { limit: 2 })).toHaveLength(2)
  })

  it('scores partial queries by how much of them a match covers', () => {
    const [m] = searchBoard(demoBoard, 'word sense disambiguation')
    expect(m.coverage).toBeLessThan(0.5)
    expect(searchBoard(demoBoard, 'byte pair encoding')[0]).toMatchObject({ id: 'n1', coverage: 1 })
  })

  it('breaks ties the same way every time: node before box, then id', () => {
    const board: BoardSnapshot = {
      clusters: [{ id: 'box', name: 'Optics', theme: 'teal', x: 0, y: 0, w: 100, h: 100 }],
      edges: [],
      nodes: [node('z', 'Optics', { clusterId: null }), node('b', 'Optics', { clusterId: null }), node('m', 'Optics', { clusterId: null })],
    }
    const first = searchBoard(board, 'optics')
    expect(first.map((m) => m.id)).toEqual(['b', 'm', 'z', 'box'])
    expect(searchBoard(structuredClone(board), 'optics')).toEqual(first)
  })

  it('caches the index per snapshot and sees a new snapshot after an edit', () => {
    expect(top(demoBoard, 'quantum')).toBeUndefined()
    const edited: BoardSnapshot = { ...demoBoard, nodes: [...demoBoard.nodes, node('q', 'Quantum NLP', { clusterId: null })] }
    expect(top(edited, 'quantum')?.id).toBe('q')
    expect(top(demoBoard, 'quantum')).toBeUndefined()
  })

  it('stays well under 5 ms a query on a 300-node board', () => {
    const board = bigBoard(300)
    const queries = ['gradient descent', 'konsep 42', 'topik 299', 'regularisasi', 'bakpropagasi', 'learning rate', 'kotak 7', 'missing thing', 'neural', 'optimisasi']
    const cold = performance.now()
    const index = buildSearchIndex(board)
    searchIndex(index, queries[0])
    const coldMs = performance.now() - cold

    const runs = 20
    const started = performance.now()
    for (let r = 0; r < runs; r++) for (const q of queries) searchIndex(index, q)
    const perQuery = (performance.now() - started) / (runs * queries.length)
    // Generous bounds so a slow CI runner doesn't flake; locally a query takes well under 1 ms.
    expect(perQuery).toBeLessThan(5)
    expect(coldMs).toBeLessThan(100)
    expect(searchIndex(index, 'topik 299')[0]?.id).toBe('n299')
  })
})

function node(id: string, title: string, extra: Partial<GraphNode> = {}): GraphNode {
  return { id, clusterId: null, kind: 'concept', title, x: 0, y: 0, ...extra }
}

// A board shaped like a real course: 300 nodes in 10 boxes, each with a takeaway and a paragraph of text.
function bigBoard(count: number): BoardSnapshot {
  const vocab = ['gradien', 'gradient', 'descent', 'neural', 'network', 'jaringan', 'saraf', 'fungsi', 'aktivasi', 'regularisasi', 'optimisasi', 'learning', 'rate', 'backpropagation', 'turunan', 'parsial', 'matriks', 'vektor', 'probabilitas', 'distribusi', 'sampel', 'model', 'data', 'pelatihan', 'validasi', 'overfitting', 'bias', 'varians', 'loss', 'akurasi']
  const pick = (i: number, k: number) => vocab[(i * 7 + k * 13) % vocab.length]
  const sentence = (i: number, k: number) => `${pick(i, k)} ${pick(i, k + 1)} dan ${pick(i, k + 2)} untuk ${pick(i, k + 3)} ${pick(i, k + 4)}.`
  const clusters = Array.from({ length: 10 }, (_, c) => ({ id: `c${c}`, name: `${c + 1}. Kotak ${c} ${pick(c, 0)}`, theme: 'teal' as const, x: c * 1000, y: 0, w: 900, h: 900 }))
  const nodes = Array.from({ length: count }, (_, i) =>
    node(`n${i}`, `Topik ${i} ${pick(i, 1)} ${pick(i, 2)}`, {
      clusterId: `c${i % 10}`,
      type: 'Konsep',
      takeaway: `Konsep ${i}: ${sentence(i, 3)}`,
      content: Array.from({ length: 6 }, (_, k) => sentence(i, k * 5)).join(' '),
    }),
  )
  return { clusters, nodes, edges: [] }
}

describe('titleForms', () => {
  it('gives the title, and the parts before and inside closing brackets', () => {
    expect(titleForms('Calvin cycle (light-independent reactions)')).toEqual(['Calvin cycle (light-independent reactions)', 'Calvin cycle', 'light-independent reactions'])
    expect(titleForms('  Glycolysis ')).toEqual(['Glycolysis'])
    expect(titleForms('(Draft) Notes')).toEqual(['(Draft) Notes'])
  })
})
