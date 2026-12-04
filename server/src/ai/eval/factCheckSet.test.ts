import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { FakeModelAdapter } from '../fakeModel'
import { ModelError } from '../model'
import { formatFactCheckResult, isFactCheckSetFile, isRight, loadFactCheckSet, runFactCheckSet, type FactCheckSet } from './factCheckSet'

const PLANTED = fileURLToPath(new URL('../../../../evals/factcheck/planted.json', import.meta.url))

const set: FactCheckSet = {
  name: 'tiny',
  kind: 'factcheck',
  cases: [
    {
      id: 'cells',
      pages: [{ page: 1, text: 'Mitochondria make ATP.' }],
      statements: [
        { title: 'Mitochondria', takeaway: 'They make ATP.', pages: [1], expect: 'supported' },
        { title: 'Ribosomes', takeaway: 'They store DNA. WRONG', pages: [1], expect: 'unsupported' },
      ],
    },
  ],
}

describe('fact-check sets', () => {
  it('loads the planted set, and tells it apart from other sets', () => {
    expect(isFactCheckSetFile(PLANTED)).toBe(true)
    const planted = loadFactCheckSet(PLANTED)
    expect(planted.cases.length).toBeGreaterThanOrEqual(4)
    expect(planted.cases.flatMap((c) => c.statements).filter((s) => s.expect === 'unsupported').length).toBeGreaterThanOrEqual(4)
    expect(isFactCheckSetFile(fileURLToPath(new URL('../../../../evals/sets/find-queries.json', import.meta.url)))).toBe(false)
  })

  it('counts a flag right only on a planted statement, and partly as not flagged', () => {
    expect(isRight('unsupported', 'unsupported')).toBe(true)
    expect(isRight('unsupported', 'partly')).toBe(false)
    expect(isRight('supported', 'partly')).toBe(true)
    expect(isRight('supported', 'unsupported')).toBe(false)
    expect(isRight('partly', null)).toBe(false)
  })

  it('runs each case through the check and tallies what it caught', async () => {
    const result = await runFactCheckSet(set, new FakeModelAdapter({ model: 'fake-check' }))
    expect(result).toMatchObject({ model: 'fake-check', caught: { flagged: 1, planted: 1 }, falseAlarms: 0, pass: true })
    expect(result.cases[0].statements.map((s) => s.got)).toEqual(['supported', 'unsupported'])
    expect(formatFactCheckResult(result)).toContain('Planted statements flagged: 1/1. False alarms on backed statements: 0.')
  })

  it('fails a case whose call fails, with the error', async () => {
    const down = new FakeModelAdapter({
      script: () => {
        throw new ModelError('provider_error', 'busy', true)
      },
    })
    const result = await runFactCheckSet(set, down)
    expect(result.pass).toBe(false)
    expect(result.cases[0].error).toBe('busy')
    expect(formatFactCheckResult(result)).toContain('cells: busy')
  })
})
