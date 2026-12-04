import { describe, expect, it } from 'vitest'
import type { Op } from '../../../../src/shared/ops'
import { FakeModelAdapter } from '../fakeModel'
import { ModelError } from '../model'
import { EVIDENCE_CHARS, evidenceFor, factCheck, factCheckMessage, PAGE_CHARS, statementsOf, verdictsOf, type Statement } from './factCheck'

const node = (id: string, title: string, data: Extract<Op, { op: 'add_node' }>['data'] = {}, kind: 'concept' | 'note' = 'concept'): Op => ({ op: 'add_node', id, clusterId: 'c1', kind, title, x: 0, y: 0, data })
const fromFile = (page?: number) => ({ sources: [{ fileId: 'f1', ...(page ? { page } : {}), kind: 'file' as const }], origin: { by: 'ai' as const, grounded: true } })
const pages = [
  { page: 1, text: 'Mitochondria make ATP.' },
  { page: 2, text: 'The nucleus holds DNA.' },
  { page: 3, text: 'Ribosomes build proteins.' },
]

describe('statementsOf', () => {
  it('takes the new nodes that cite the file, with their takeaway and pages', () => {
    const ops: Op[] = [
      { op: 'add_cluster', id: 'c1', name: 'Cells', theme: 'emerald', x: 0, y: 0, w: 400, h: 300 },
      node('n1', 'Mitochondria', { takeaway: 'They make ATP.', ...fromFile(1) }),
      node('n2', 'Nucleus', fromFile()),
      node('n3', 'Ribosomes', { sources: [{ fileId: 'f1', page: 3 }], origin: { by: 'ai', grounded: false } }),
      node('n4', 'A check', fromFile(2), 'note'),
      node('n5', 'Golgi', { sources: [{ fileId: 'other', page: 1 }] }),
      node('n6', 'Lysosome'),
      { op: 'add_edge', id: 'e1', from: 'n1', to: 'n2', label: 'part of' },
    ]
    expect(statementsOf(ops, 'f1')).toEqual([
      { nodeId: 'n1', text: 'Mitochondria: They make ATP.', pages: [1] },
      { nodeId: 'n2', text: 'Nucleus', pages: [null] },
    ])
  })
})

describe('evidenceFor', () => {
  const s = (nodeId: string, ...p: (number | null)[]): Statement => ({ nodeId, text: nodeId, pages: p })

  it('shows only the cited pages, in file order', () => {
    const e = evidenceFor([s('a', 3), s('b', 1)], pages)
    expect(e.pages.map((p) => p.page)).toEqual([1, 3])
    expect(e.statements.map((x) => x.nodeId)).toEqual(['a', 'b'])
  })

  it('shows every page for a statement that cites the whole file', () => {
    expect(evidenceFor([s('a', null)], pages).pages.map((p) => p.page)).toEqual([1, 2, 3])
  })

  it('cuts long pages, stops at the budget, and leaves out statements whose pages did not fit', () => {
    const long = Array.from({ length: 30 }, (_, i) => ({ page: i + 1, text: 'x'.repeat(PAGE_CHARS + 500) }))
    const e = evidenceFor([s('a', 1), s('b', 30)], long)
    expect(e.pages.every((p) => p.text.length === PAGE_CHARS)).toBe(true)
    expect(e.pages.reduce((n, p) => n + p.text.length, 0)).toBeLessThanOrEqual(EVIDENCE_CHARS)
    expect(e.statements.map((x) => x.nodeId)).toEqual(['a', 'b'])
    const many = evidenceFor(Array.from({ length: 30 }, (_, i) => s(`n${i + 1}`, i + 1)), long)
    expect(many.statements.length).toBe(Math.floor(EVIDENCE_CHARS / PAGE_CHARS))
  })

  it('drops a page that is gone, and a statement that cites only it', () => {
    expect(evidenceFor([s('a', 9)], pages)).toEqual({ pages: [], statements: [] })
  })
})

describe('factCheckMessage', () => {
  it('lists the pages, then numbered statements with what they cite', () => {
    const e = evidenceFor([{ nodeId: 'a', text: 'Mitochondria: they make ATP.', pages: [1] }, { nodeId: 'b', text: 'Nucleus', pages: [null] }], pages.slice(0, 2))
    expect(factCheckMessage(e)).toBe(
      'Pages:\n[page 1]\nMitochondria make ATP.\n\n[page 2]\nThe nucleus holds DNA.\n\nStatements:\ns1 (page 1): Mitochondria: they make ATP.\ns2 (any page): Nucleus',
    )
  })
})

describe('verdictsOf', () => {
  const statements: Statement[] = [
    { nodeId: 'n1', text: 'a', pages: [1] },
    { nodeId: 'n2', text: 'b', pages: [2] },
    { nodeId: 'n3', text: 'c', pages: [3] },
  ]

  it('maps ids to nodes, drops unknown and repeated ids, and keeps notes only when not supported', () => {
    const out = verdictsOf(
      {
        checks: [
          { id: 's1', verdict: 'supported', note: 'fine' },
          { id: 's2', verdict: 'unsupported', note: `  ${'y'.repeat(300)}  ` },
          { id: 's2', verdict: 'supported', note: '' },
          { id: 's9', verdict: 'partly', note: 'gone' },
          { id: 'node 3', verdict: 'partly', note: 'odd id' },
        ],
      },
      statements,
    )
    expect(out).toEqual([
      { target: { nodeId: 'n1' }, verdict: 'supported' },
      { target: { nodeId: 'n2' }, verdict: 'unsupported', note: 'y'.repeat(160) },
    ])
  })
})

describe('factCheck', () => {
  const ops = [node('n1', 'Mitochondria', { takeaway: 'They make ATP.', ...fromFile(1) }), node('n2', 'Nucleus', { takeaway: 'It makes ATP. WRONG', ...fromFile(2) })]

  it('asks the checker once and charges what it cost', async () => {
    const checker = new FakeModelAdapter({ model: 'cheap' })
    const charged: string[] = []
    const checks = await factCheck({ checker, ops, fileId: 'f1', pages, charge: (u) => charged.push(u.model) })
    expect(checks).toEqual([
      { target: { nodeId: 'n1' }, verdict: 'supported' },
      { target: { nodeId: 'n2' }, verdict: 'unsupported', note: 'The pages say otherwise.' },
    ])
    expect(checker.calls.map((c) => c.task)).toEqual(['check'])
    expect(charged).toEqual(['cheap'])
  })

  it('makes no call when no node cites the file', async () => {
    const checker = new FakeModelAdapter()
    expect(await factCheck({ checker, ops, fileId: 'other', pages, charge: () => {} })).toEqual([])
    expect(checker.calls).toEqual([])
  })

  it('charges a failed call and throws it', async () => {
    const usage = { model: 'cheap', tokensIn: 10, tokensOut: 0, costUsd: 0.001 }
    const checker = new FakeModelAdapter({
      script: () => {
        throw new ModelError('provider_error', 'busy', true, usage)
      },
    })
    const charged: unknown[] = []
    await expect(factCheck({ checker, ops, fileId: 'f1', pages, charge: (u) => charged.push(u) })).rejects.toThrow('busy')
    expect(charged).toEqual([usage])
  })
})
