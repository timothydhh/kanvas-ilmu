import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { AiStreamEvent } from '../../../../src/shared/ai'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import type { Op, OpBatch } from '../../../../src/shared/ops'
import { FakeModelAdapter } from '../fakeModel'
import type { EvalSet } from './evalSet'
import { formatResult, loadEvalSet, runEvalSet } from './run'
import { scoreDanglingEdges, scoreDuplicates, scoreNodeCount, scoreValid } from './scorers'

const node = (id: string, title: string): Op => ({ op: 'add_node', id, clusterId: null, kind: 'concept', title, x: 0, y: 0 })
const done = (ops: Op[]): AiStreamEvent => {
  const batch: OpBatch = { batchId: 'b', schemaVersion: 1, boardId: 'x', author: { type: 'ai', id: 'j' }, ops, state: 'proposed', baseVersion: 0, createdAt: '2026-12-03T00:00:00Z' }
  return { type: 'done', batch }
}

describe('scorers', () => {
  it('valid: needs a done event whose batch passes checkBatch', () => {
    expect(scoreValid(sampleBoard, [done([node('n1', 'New')])]).pass).toBe(true)
    expect(scoreValid(sampleBoard, [done([node('a', 'Clashes with an existing id')])])).toMatchObject({ pass: false, hard: true })
    expect(scoreValid(sampleBoard, [{ type: 'error', code: 'provider_error', message: 'down', retryable: true }])).toMatchObject({ pass: false, detail: 'provider_error: down' })
    expect(scoreValid(sampleBoard, [])).toMatchObject({ pass: false, detail: 'no terminal event' })
  })

  it('nodes: only a hard check when a range is given', () => {
    const ops = [node('n1', 'A'), node('n2', 'B')]
    expect(scoreNodeCount(ops, undefined)).toEqual({ name: 'nodes', value: 2, pass: true, hard: false })
    expect(scoreNodeCount(ops, [1, 2]).pass).toBe(true)
    expect(scoreNodeCount(ops, [3, 9])).toMatchObject({ pass: false, detail: '2 nodes, expected 3 to 9' })
  })

  it('duplicates: counts titles that repeat the board or the proposal, ignoring case and spacing', () => {
    const ops = [node('n1', 'node A'), node('n2', 'Fresh'), node('n3', ' fresh '), node('n4', 'Other')]
    const s = scoreDuplicates(sampleBoard, ops, 0)
    expect(s.value).toBe(0.5)
    expect(s).toMatchObject({ pass: false, detail: '2 repeated titles' })
    expect(scoreDuplicates(sampleBoard, ops, 0.5).pass).toBe(true)
    expect(scoreDuplicates(sampleBoard, [], 0).value).toBe(0)
  })

  it('dangling edges: ends must be on the board or in the proposal', () => {
    const ops: Op[] = [node('n1', 'New'), { op: 'add_edge', id: 'x1', from: 'n1', to: 'a', label: 'used in' }, { op: 'add_edge', id: 'x2', from: 'n1', to: 'ghost', label: 'used in' }]
    expect(scoreDanglingEdges(sampleBoard, ops)).toMatchObject({ value: 1, pass: false })
  })
})

describe('runEvalSet', () => {
  it('passes the smoke set on the fake model', async () => {
    const set = loadEvalSet(fileURLToPath(new URL('../../../../evals/sets/smoke.json', import.meta.url)))
    const result = await runEvalSet(set, new FakeModelAdapter())
    expect(result.cases.filter((c) => !c.pass)).toEqual([])
    expect(result.cases.map((c) => c.id)).toEqual(set.cases.map((c) => c.id))
  })

  it('fails a case and says why when the model fails or the request is wrong', async () => {
    const set: EvalSet = {
      name: 'broken',
      cases: [
        { id: 'too-few', board: 'empty', request: { kind: 'generate_map', input: { kind: 'topic', topic: 'Optics' } }, expect: { nodes: [20, 30], maxDuplicateRate: 0 } },
        { id: 'bad-request', board: 'empty', request: { kind: 'generate_map' }, expect: { maxDuplicateRate: 0 } },
        { id: 'unknown-node', board: 'sample', request: { kind: 'expand_node', nodeId: 'zz', mode: 'deeper' }, expect: { maxDuplicateRate: 0 } },
      ],
    }
    const result = await runEvalSet(set, new FakeModelAdapter())
    expect(result.cases.map((c) => c.pass)).toEqual([false, false, false])
    // Time to the first ops: the too-few map still streamed its box; the others sent nothing.
    expect(result.cases.map((c) => c.firstMs === null)).toEqual([false, true, true])
    expect(result.cases[0].firstMs).toBeLessThanOrEqual(result.cases[0].ms)

    const table = formatResult(result)
    expect(table).toContain('Total: 0/3 passed')
    expect(table).toContain('too-few: nodes: 5 nodes, expected 20 to 30')
    expect(table).toMatch(/bad-request: valid: invalid request: input/)
    expect(table).toContain('unknown-node: valid: invalid_input: node zz is not on board eval-board')
  })

  it('rejects a set file that does not match the format', () => {
    expect(() => loadEvalSet(fileURLToPath(new URL('../../../package.json', import.meta.url)))).toThrow(/not a valid eval set/)
  })
})
