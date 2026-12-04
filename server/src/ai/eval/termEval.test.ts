import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { AiJobKind, AiStreamEvent } from '../../../../src/shared/ai'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import { FakeModelAdapter } from '../fakeModel'
import { loadEvalSet, runEvalSet } from './run'
import { scoreAnswer, scoreCase, scoreValid } from './scorers'

// The term menu (LX10) in the eval: its answers may propose nothing, and must always say something.

const job = (kind: AiJobKind): AiStreamEvent => ({ type: 'job', jobId: 'j', batchId: 'b', kind })
const message = (text: string): AiStreamEvent[] => [
  { type: 'message_start', messageId: 'm' },
  { type: 'message_delta', messageId: 'm', text },
  { type: 'message_end', messageId: 'm' },
]
const nothing: AiStreamEvent = { type: 'done', batch: null }

describe('term answers in the eval', () => {
  it('valid: no proposal is fine for a term answer or a chat turn, not for a map', () => {
    expect(scoreValid(sampleBoard, [job('explain_term'), nothing]).pass).toBe(true)
    expect(scoreValid(sampleBoard, [job('chat'), nothing]).pass).toBe(true)
    expect(scoreValid(sampleBoard, [job('generate_map'), nothing])).toMatchObject({ pass: false, hard: true, detail: 'no proposal' })
  })

  it('answer: a hard check on term answers only, failing when no text streamed', () => {
    expect(scoreAnswer([...message('BPE merges pairs.'), nothing])).toMatchObject({ name: 'answer', value: 17, pass: true, hard: true })
    expect(scoreAnswer([...message('  '), nothing])).toMatchObject({ pass: false, detail: 'no answer text' })
    expect(scoreAnswer([nothing])).toMatchObject({ pass: false })
    const names = (events: AiStreamEvent[]) => scoreCase(sampleBoard, events, { maxDuplicateRate: 0 }).map((s) => s.name)
    expect(names([job('explain_term'), nothing])).toContain('answer')
    expect(names([job('chat'), nothing])).not.toContain('answer')
  })

  it('passes the explain-term set on the fake model', async () => {
    const set = loadEvalSet(fileURLToPath(new URL('../../../../evals/sets/explain-term.json', import.meta.url)))
    const result = await runEvalSet(set, new FakeModelAdapter())
    expect(result.cases.filter((c) => !c.pass)).toEqual([])
    const actions = new Set(set.cases.map((c) => c.request.action))
    expect([...actions].sort()).toEqual(['ask', 'compare', 'explain', 'more', 'related'])
    // The board answers this one, so it costs nothing.
    expect(result.cases.find((c) => c.id === 'related-found-on-the-board')).toMatchObject({ tokensIn: 0, tokensOut: 0 })
  })
})
