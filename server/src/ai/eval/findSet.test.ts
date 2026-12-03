import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { checkBatch, OP_SCHEMA_VERSION, type Op } from '../../../../src/shared/ops'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { FIND_BOARDS, formatFindResult, isFindSetFile, loadFindSet, runFindCase, runFindSet, type FindSet } from './findSet'
import { fisikaBoard } from './fisikaBoard'

const FIND_SET = fileURLToPath(new URL('../../../../evals/sets/find-queries.json', import.meta.url))

describe('find-query eval set', () => {
  const set = loadFindSet(FIND_SET)
  const result = runFindSet(set)

  it('lands on the right node or box first in at least 90% of queries (Study Friend FG3)', () => {
    expect(set.cases.length).toBeGreaterThanOrEqual(60)
    expect(result.top1, formatFindResult(result)).toBeGreaterThanOrEqual(0.9)
    expect(result.pass).toBe(true)
  })

  it('covers every board, boxes, paths and queries that should find nothing', () => {
    expect(new Set(set.cases.map((c) => c.board))).toEqual(new Set(Object.keys(FIND_BOARDS)))
    expect(set.cases.filter((c) => c.expect === null).length).toBeGreaterThanOrEqual(5)
    expect(set.cases.filter((c) => c.expect && 'cluster' in c.expect).length).toBeGreaterThanOrEqual(5)
    expect(set.cases.filter((c) => c.path).length).toBeGreaterThanOrEqual(2)
    expect(new Set(set.cases.map((c) => c.id)).size).toBe(set.cases.length)
  })

  it('points every expected id at something on its board', () => {
    for (const c of set.cases) {
      const board = FIND_BOARDS[c.board]
      const nodes = new Set(board.nodes.map((n) => n.id))
      const boxes = new Set(board.clusters.map((b) => b.id))
      if (c.expect) expect('node' in c.expect ? nodes.has(c.expect.node) : boxes.has(c.expect.cluster), c.id).toBe(true)
      for (const id of c.path ?? []) expect(nodes.has(id), c.id).toBe(true)
    }
  })

  it('is told apart from job sets by its kind', () => {
    expect(isFindSetFile(FIND_SET)).toBe(true)
    expect(isFindSetFile(fileURLToPath(new URL('../../../../evals/sets/smoke.json', import.meta.url)))).toBe(false)
    expect(isFindSetFile(fileURLToPath(new URL('../../../package.json', import.meta.url)))).toBe(false)
  })
})

describe('runFindSet', () => {
  it('scores top-1, top-3 and the target, and lists misses', () => {
    const set: FindSet = {
      name: 'tiny',
      kind: 'find',
      target: 0.9,
      cases: [
        { id: 'hit', board: 'demo', query: 'attention', expect: { node: 'n8' } },
        { id: 'second', board: 'demo', query: 'attention', expect: { node: 'n9' } },
        { id: 'none', board: 'demo', query: 'photosynthesis', expect: null },
        { id: 'path', board: 'demo', query: 'from tokenization to one-hot encoding', path: ['n1', 'n4'] },
      ],
    }
    const result = runFindSet(set)
    expect(result.cases.map((c) => [c.id, c.top1, c.top3])).toEqual([
      ['hit', true, true],
      ['second', false, true],
      ['none', true, true],
      ['path', true, true],
    ])
    expect(result).toMatchObject({ top1: 0.75, top3: 1, pass: false })
    const table = formatFindResult(result)
    expect(table).toContain('Top-1: 3/4 (75.0%), target 90.0%: FAIL')
    expect(table).toContain('second: "attention" expected node n9, got node n8')
  })

  it('fails a path case whose order is wrong', () => {
    expect(runFindCase({ id: 'p', board: 'demo', query: 'from tokenization to one-hot encoding', path: ['n4', 'n1'] }).top1).toBe(false)
  })

  it('rejects a set that is not a find set', () => {
    expect(() => loadFindSet(fileURLToPath(new URL('../../../../evals/sets/smoke.json', import.meta.url)))).toThrow(/not a valid find set/)
  })
})

describe('fisikaBoard', () => {
  it('is a valid board: it builds from an empty one through checkBatch', () => {
    const ops = buildOps(fisikaBoard)
    const checked = checkBatch(
      { clusters: [], nodes: [], edges: [] },
      { batchId: 'b', schemaVersion: OP_SCHEMA_VERSION, boardId: 'x', author: { type: 'user', id: 'u' }, ops, state: 'applied', baseVersion: 0, createdAt: '2026-12-03T00:00:00Z' },
    )
    expect(checked.ok ? [] : checked.errors).toEqual([])
  })
})

function buildOps(board: BoardSnapshot): Op[] {
  return [
    ...board.clusters.map((c): Op => ({ op: 'add_cluster', ...c })),
    ...board.nodes.map(({ id, clusterId, kind, title, x, y, fields, ...data }): Op => ({ op: 'add_node', id, clusterId, kind, title, x, y, data, ...(fields ? { fields } : {}) })),
    ...board.edges.map((e): Op => ({ op: 'add_edge', ...e })),
  ]
}
