import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { defaultScript, FakeModelAdapter, type FakeScript } from '../fakeModel'
import { formatFlowResult, isFlowSetFile, loadFlowSet, runFlowCase, runFlowSet, type FlowCase } from './flowSet'

const FLOW_SET = fileURLToPath(new URL('../../../../evals/sets/friend-flow-c.json', import.meta.url))

describe('Flow C eval set (C2.3)', () => {
  const set = loadFlowSet(FLOW_SET)

  it('covers FR7 to FR10 in English and Indonesian, with unique ids', () => {
    const ids = set.cases.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const part of ['next', 'explain', 'difference', 'quiz', 'upload']) expect(ids.some((id) => id.includes(part))).toBe(true)
    expect(ids.some((id) => id.startsWith('id-'))).toBe(true)
  })

  it('passes on the default fake', async () => {
    const result = await runFlowSet(set, new FakeModelAdapter())
    expect(result.cases.filter((c) => !c.pass), formatFlowResult(result)).toEqual([])
  })

  it('is told apart from other sets by its kind', () => {
    expect(isFlowSetFile(FLOW_SET)).toBe(true)
    expect(isFlowSetFile(fileURLToPath(new URL('../../../../evals/sets/goal-to-map.json', import.meta.url)))).toBe(false)
    expect(() => loadFlowSet(fileURLToPath(new URL('../../../../evals/sets/goal-to-map.json', import.meta.url)))).toThrow(/not a valid Flow C set/)
  })
})

describe('runFlowCase', () => {
  const next: FlowCase = { id: 'next', board: 'demo', turns: [{ say: 'What should I do next?', expect: { actions: [{ kind: 'focus', target: { nodeId: 'n2' } }] } }] }

  it('names the turn and the difference when a check fails', async () => {
    const result = await runFlowCase(next, new FakeModelAdapter())
    expect(result).toMatchObject({ pass: false, turns: 1, detail: 'turn 1: actions [{"kind":"focus","target":{"nodeId":"n1"}}], expected [{"kind":"focus","target":{"nodeId":"n2"}}]' })
  })

  it('fails a turn whose stream ends in an error, and stops there', async () => {
    const broken: FakeScript = (call) => (call.task === 'friend' ? { intent: 'nonsense', reply: 'x' } : defaultScript(call))
    const result = await runFlowCase({ ...next, turns: [...next.turns, ...next.turns] }, new FakeModelAdapter({ script: broken }))
    expect(result).toMatchObject({ pass: false, turns: 1, detail: expect.stringMatching(/^turn 1: invalid_output/) })
  })

  it('saves the mastery a quiz sets, as the client would', async () => {
    const quiz: FlowCase = {
      id: 'quiz',
      board: 'demo',
      turns: [
        { say: 'Quiz me on Tokenization', expect: {} },
        { say: 'Tokens', expect: { actions: [{ kind: 'set_mastery', nodeId: 'n1', status: 'mastered' }] } },
        // Tokenization is understood now, so the path moves on.
        { say: 'What should I do next?', expect: { actions: [{ kind: 'focus', target: { nodeId: 'n2' } }] } },
      ],
    }
    expect(await runFlowCase(quiz, new FakeModelAdapter())).toMatchObject({ pass: true, turns: 3 })
  })
})
