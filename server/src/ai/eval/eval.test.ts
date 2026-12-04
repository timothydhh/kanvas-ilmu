import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type { AiStreamEvent } from '../../../../src/shared/ai'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import type { Op, OpBatch } from '../../../../src/shared/ops'
import { makeDocx, makePdf } from '../extract/testFiles'
import { FakeModelAdapter } from '../fakeModel'
import type { EvalSet } from './evalSet'
import { filesSet, formatComparison, formatResult, loadEvalSet, runEvalSet } from './run'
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

describe('file cases', () => {
  const dirs: string[] = []
  const folder = (files: Record<string, Uint8Array | string>) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kanvas-eval-'))
    dirs.push(dir)
    for (const [name, bytes] of Object.entries(files)) writeFileSync(path.join(dir, name), bytes)
    return dir
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('makes one map case per file in a folder, skipping hidden files, and runs them', async () => {
    const dir = folder({
      'week 1.pdf': makePdf([['Cells are the unit of life.', 'The membrane controls what enters.'], ['Mitochondria make ATP.']]),
      'syllabus.docx': makeDocx(['Week 1: cells', 'Week 2: energy']),
      '.DS_Store': 'junk',
    })
    const set = filesSet(dir)
    expect(set.cases.map((c) => c.id)).toEqual(['syllabus.docx', 'week 1.pdf'])

    const result = await runEvalSet(set, new FakeModelAdapter())
    expect(result.cases.filter((c) => !c.pass)).toEqual([])
    expect(result.cases.every((c) => c.firstMs !== null)).toBe(true)
    expect(formatResult(result)).toMatch(/Total: 2\/2 passed, \d+ tokens, \$0\.0000, first ops median \d+ ms, slowest \d+ ms/)
  })

  it('fails a file that cannot be read, and says why', async () => {
    const result = await runEvalSet(filesSet(folder({ 'scan.pdf': 'not a pdf' })), new FakeModelAdapter())
    expect(result.cases[0].pass).toBe(false)
    expect(formatResult(result)).toContain('scan.pdf: valid: input_unreadable')
  })

  it('reads a set file\'s `file` relative to the set', async () => {
    const dir = folder({ 'notes.md': '# Optics\n- Lenses\n- Mirrors' })
    const setFile = path.join(dir, 'set.json')
    writeFileSync(setFile, JSON.stringify({ name: 'one file', cases: [{ id: 'notes', file: 'notes.md', request: { kind: 'generate_map', input: { kind: 'file', fileId: 'eval-file' } } }] }))
    const set = loadEvalSet(setFile)
    expect(set.cases[0].file).toBe(path.join(dir, 'notes.md'))
    expect((await runEvalSet(set, new FakeModelAdapter())).cases[0].pass).toBe(true)
  })

  it('refuses an empty folder', () => {
    expect(() => filesSet(folder({ '.hidden': 'x' }))).toThrow(/has no files to run/)
  })
})

describe('formatComparison', () => {
  it('prints one row per model', () => {
    const job = (firstMs: number | null) => ({ id: 'x', pass: true, scores: [], tokensIn: 0, tokensOut: 0, costUsd: 0, ms: 0, firstMs })
    const table = formatComparison([
      { model: 'claude-opus-5-5', passed: 14, ran: 15, costUsd: 2.5, jobCases: [job(4000), job(9000), job(null)] },
      { model: 'claude-haiku-5-5', passed: 12, ran: 15, costUsd: 0.05, jobCases: [] },
    ])
    expect(table).toMatch(/claude-opus-5-5 +14\/15 +\$2\.5000 +6500 +9000/)
    expect(table).toMatch(/claude-haiku-5-5 +12\/15 +\$0\.0500 +- +-/)
  })
})
