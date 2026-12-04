import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Op } from '../../../../src/shared/ops'
import { FakeModelAdapter } from '../fakeModel'
import { CHECK_LABEL } from '../stream/checks'
import { formatResult, loadEvalSet, runEvalSet } from './run'
import { scoreChecks, scoreKept } from './scorers'

// C2.5 in the eval: a planted wrong fact is kept on the map and flagged, not replaced.

const node = (id: string, title: string, kind: 'concept' | 'note' = 'concept'): Op => ({ op: 'add_node', id, clusterId: null, kind, title, x: 0, y: 0 })
const checkEdge = (from: string, to: string): Op => ({ op: 'add_edge', id: `e-${from}`, from, to, label: 'custom', customLabel: CHECK_LABEL })

describe('scorers for source handling', () => {
  it('checks: counts notes linked by a check edge, and is only hard when a range is given', () => {
    const ops = [node('n1', 'Boiling point'), node('n2', 'Check: Boiling point', 'note'), checkEdge('n2', 'n1'), node('n3', 'A plain note', 'note')]
    expect(scoreChecks(ops, undefined)).toEqual({ name: 'checks', value: 1, pass: true, hard: false })
    expect(scoreChecks(ops, [1, 3]).pass).toBe(true)
    expect(scoreChecks(ops, [0, 0])).toMatchObject({ pass: false, hard: true, detail: '1 check, expected 0 to 0' })
  })

  it('kept: fails when a concept node says the alternative, but not when only the check note does', () => {
    const flagged = [node('n1', 'Water boils at 50 degrees'), node('n2', 'Check: boils at 100', 'note'), checkEdge('n2', 'n1')]
    expect(scoreKept(flagged, '100')).toMatchObject({ name: 'kept', value: 0, pass: true, hard: true })
    const replaced = [node('n1', 'Water boils at  100 degrees')]
    expect(scoreKept(replaced, '100 Degrees')).toMatchObject({ value: 1, pass: false, detail: '1 node says "100 Degrees" instead of the material' })
  })
})

describe('the sources set', () => {
  it('passes on the fake model, which flags the planted error', async () => {
    const set = loadEvalSet(fileURLToPath(new URL('../../../../evals/sets/sources.json', import.meta.url)))
    const result = await runEvalSet(set, new FakeModelAdapter())
    expect(formatResult(result)).toContain(`Total: ${set.cases.length}/${set.cases.length} passed`)
    const planted = result.cases.find((c) => c.id === 'planted-error-kept-and-flagged')!
    expect(planted.scores.find((s) => s.name === 'checks')).toMatchObject({ value: 1, pass: true, hard: true })
    expect(planted.scores.find((s) => s.name === 'kept')).toMatchObject({ value: 0, pass: true })
  })
})
