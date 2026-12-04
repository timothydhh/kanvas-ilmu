import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { formatRouteResult, isRouteSetFile, loadRouteSet, runRouteCase, runRouteSet } from './routeSet'

const ROUTING = fileURLToPath(new URL('../../../../evals/assistant/routing.json', import.meta.url))

describe('assistant routing eval (U11)', () => {
  it('routes at least 9 in 10 messages of evals/assistant/routing.json right', () => {
    expect(isRouteSetFile(ROUTING)).toBe(true)
    const set = loadRouteSet(ROUTING)
    expect(set.cases.length).toBeGreaterThanOrEqual(10)
    const result = runRouteSet(set)
    expect(result.accuracy, formatRouteResult(result)).toBeGreaterThanOrEqual(0.9)
    expect(result.pass).toBe(true)
  })

  it('scores the node a job is about, not only its kind', () => {
    const wrongNode = runRouteCase({ id: 'x', board: 'fisika', selected: ['f2'], message: 'expand this', expect: 'expand_node', node: 'f3' })
    expect(wrongNode).toMatchObject({ pass: false, expected: 'expand_node f3', got: 'expand_node f2', rule: 'expand' })
    expect(formatRouteResult({ set: 's', target: 0.9, cases: [wrongNode], accuracy: 0, pass: false })).toContain('Routed right: 0/1 (0.0%), target 90%: FAIL')
  })
})
