import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { defaultScript, FakeModelAdapter, type FakeScript } from '../fakeModel'
import { PROMPT_FIELDS } from '../friend/prompt'
import { formatFriendResult, isFriendSetFile, loadFriendSet, medianTurns, runFriendSet, type FriendSet } from './friendSet'

const GOAL_SET = fileURLToPath(new URL('../../../../evals/sets/goal-to-map.json', import.meta.url))

/** Asks `questions` chip questions for each goal, then builds; other tasks get the default fake. */
const asksThenBuilds = (questions: number): FakeScript => (call) => {
  if (call.task !== 'friend') return defaultScript(call)
  const left = Number(new RegExp(`^${PROMPT_FIELDS.questionsLeft}: (\\d+)$`, 'm').exec(call.messages[0].content)?.[1])
  return 3 - left < questions
    ? { intent: 'clarify', reply: 'One question first?', choices: { options: ['Option A', 'Option B'], multi: false } }
    : { intent: 'build_map', reply: 'Here is a starter map.', goal: 'The goal' }
}

describe('goal-to-map eval set', () => {
  const set = loadFriendSet(GOAL_SET)

  it('has at least 10 goals in English and Indonesian with unique ids', () => {
    expect(set.cases.length).toBeGreaterThanOrEqual(10)
    expect(new Set(set.cases.map((c) => c.lang))).toEqual(new Set(['en', 'id']))
    expect(new Set(set.cases.map((c) => c.id)).size).toBe(set.cases.length)
    expect(set.maxTurns).toBe(3)
  })

  it('turns every goal into a valid starter map within 3 turns on the default fake (Study Friend FG1)', async () => {
    const result = await runFriendSet(set, new FakeModelAdapter())
    expect(result.cases.filter((c) => !c.pass), formatFriendResult(result)).toEqual([])
    expect(result.cases.every((c) => c.turns <= 3 && c.questions <= 2 && c.nodes > 0)).toBe(true)
    expect(medianTurns(result)).toBeLessThanOrEqual(3)
  })

  it('is told apart from job and find sets by its kind', () => {
    expect(isFriendSetFile(GOAL_SET)).toBe(true)
    expect(isFriendSetFile(fileURLToPath(new URL('../../../../evals/sets/smoke.json', import.meta.url)))).toBe(false)
    expect(() => loadFriendSet(fileURLToPath(new URL('../../../../evals/sets/find-queries.json', import.meta.url)))).toThrow(/not a valid Friend set/)
  })
})

describe('runFriendSet', () => {
  const set: FriendSet = {
    name: 'tiny',
    kind: 'friend',
    maxTurns: 3,
    cases: [{ id: 'nlp', lang: 'en', board: 'empty', goal: 'I want to study NLP', answers: ['Some Python', 'An exam'] }],
  }

  it('sends the case answers to the questions and passes with two questions in three turns', async () => {
    const model = new FakeModelAdapter({ script: asksThenBuilds(2) })
    const result = await runFriendSet(set, model)
    expect(result.cases[0]).toMatchObject({ pass: true, turns: 3, questions: 2 })
    const prompts = model.calls.filter((c) => c.task === 'friend').map((c) => c.messages[0].content)
    expect(prompts[1]).toContain(`${PROMPT_FIELDS.message}: "Some Python"`)
    expect(prompts[2]).toContain(`${PROMPT_FIELDS.message}: "An exam"`)
  })

  it('fails a case that needs a fourth turn and a model that never builds, and says why', async () => {
    const slow = await runFriendSet(set, new FakeModelAdapter({ script: asksThenBuilds(3) }))
    expect(slow.cases[0]).toMatchObject({ pass: false, turns: 3, questions: 3, detail: 'no starter map after 3 turns' })

    const chatty = await runFriendSet(set, new FakeModelAdapter({ script: (call) => (call.task === 'friend' ? { intent: 'answer', reply: 'Tell me more.' } : defaultScript(call)) }))
    expect(chatty.cases[0]).toMatchObject({ pass: false, questions: 0 })
    expect(medianTurns(chatty)).toBe(Infinity)
    const table = formatFriendResult(chatty)
    expect(table).toContain('Total: 0/1 reached a valid starter map within 3 turns; median over 3 turns')
    expect(table).toContain('nlp: no starter map after 3 turns')
  })

  it('leaves out the cases after it is told to stop, and says how many', async () => {
    const goals = loadFriendSet(GOAL_SET)
    let ran = 0
    const result = await runFriendSet(goals, new FakeModelAdapter(), { stop: () => ran++ >= 2 })
    expect(result.cases).toHaveLength(2)
    expect(result.skipped).toBe(goals.cases.length - 2)
    expect(formatFriendResult(result)).toContain(`Total: 2/2 reached a valid starter map within 3 turns (${goals.cases.length - 2} not run);`)
  })
})
