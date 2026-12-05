import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { FakeModelAdapter } from '../fakeModel'
import type { ModelAdapter, ModelUsage, StreamEnd, StructuredRequest } from '../model'
import { DemoSetSchema, formatDemoResult, loadDemoSet, pickChoice, runDemoSet, type DemoSet } from './demoSet'

const CALVIN = fileURLToPath(new URL('../../../../evals/demo/calvin.json', import.meta.url))

const set = (turns: unknown[], extra: Record<string, unknown> = {}): DemoSet =>
  DemoSetSchema.parse({ name: 'test', kind: 'demo', file: { name: 'notes.pdf', pages: ['Cells\nThe nucleus holds the DNA.', 'Energy\nMitochondria make ATP.'] }, turns, ...extra })

/** The fake model with a price on every call, so the check's share of the cost can be measured. */
function priced(inner: ModelAdapter, usdPerCall: number): ModelAdapter {
  const price = (u: ModelUsage): ModelUsage => ({ ...u, costUsd: usdPerCall })
  return {
    provider: inner.provider,
    model: inner.model,
    generate: async <T,>(r: StructuredRequest<T>) => {
      const out = await inner.generate(r)
      return { ...out, usage: price(out.usage) }
    },
    ...(inner.streamJson
      ? {
          async *streamJson(r: StructuredRequest<unknown>): AsyncGenerator<string, StreamEnd, void> {
            const end = yield* inner.streamJson!(r)
            return { ...end, usage: price(end.usage) }
          },
        }
      : {}),
  }
}

const mapTurn = { say: 'Make me a map of this', attach: true, accept: true, expect: { route: 'file_on_empty_board', sourced: true, factCheck: true } }

describe('demo sets', () => {
  it('loads the Calvin cycle set, and needs either "say" or "pick" in a turn', () => {
    const calvin = loadDemoSet(CALVIN)
    expect(calvin.turns).toHaveLength(4)
    expect(calvin.file.pages).toHaveLength(3)
    expect(path.basename(CALVIN)).toBe('calvin.json')
    expect(DemoSetSchema.safeParse({ ...calvin, turns: [{ say: 'hi', pick: 'x' }] }).success).toBe(false)
    expect(DemoSetSchema.safeParse({ ...calvin, turns: [{ attach: true }] }).success).toBe(false)
    expect(DemoSetSchema.safeParse({ ...calvin, file: { ...calvin.file, name: 'notes.docx' } }).success).toBe(false)
  })

  it('picks the first option that matches, else the first one', () => {
    expect(pickChoice(['Splits water', 'Fixes CO2 onto RuBP'], 'rubisco|co2')).toBe('Fixes CO2 onto RuBP')
    expect(pickChoice(['Know the basics', 'Just show me'], 'rubisco')).toBe('Know the basics')
    expect(pickChoice([], 'x')).toBeNull()
  })

  it('runs the chat session through the assistant route: map, fact-check, accept, then a quiz on the map', async () => {
    const result = await runDemoSet(set([mapTurn, { say: 'Quiz me on this', expect: { choices: true } }, { pick: 'idea', expect: {} }]), new FakeModelAdapter(), new FakeModelAdapter())
    expect(result.turns.map((t) => t.problems)).toEqual([[], [], []])
    expect(result.pass).toBe(true)
    expect(result.turns[0].route).toBe('file_on_empty_board')
    expect(result.turns[0].note).toMatch(/^\d+ nodes; checked: \d+ supported/)
    // The quiz is about the accepted map, and the pick answers one of its options.
    expect(result.turns[1].route).toBe('chat')
    expect(result.turns[2].said).toMatch(/idea/i)
    // The fake model costs nothing, so there's no share to measure.
    expect(result.checkShare).toBeNull()
    expect(formatDemoResult(result)).toContain('Total: pass, $0.0000')
  })

  it('reports what the chat would have got wrong', async () => {
    const result = await runDemoSet(set([{ say: 'What is the Calvin cycle?', accept: true, expect: { route: 'explain', fileSources: true, factCheck: true, action: 'set_mastery' } }]), new FakeModelAdapter(), null)
    expect(result.pass).toBe(false)
    expect(result.turns[0].problems).toEqual(['routed to chat, expected explain', 'no fact-check', 'the answer cites no page of the file', 'no set_mastery action', 'nothing to accept'])
    expect(formatDemoResult(result)).toContain('turn 1: routed to chat, expected explain')
  })

  it("measures the fact-check's share of the map's cost, and fails the set over the limit", async () => {
    const model = priced(new FakeModelAdapter(), 0.01)
    const checker = priced(new FakeModelAdapter(), 0.002)
    const over = await runDemoSet(set([mapTurn], { maxCheckShare: 0.01 }), model, checker)
    const [turn] = over.turns
    expect(turn.pass).toBe(true)
    expect(turn.checkUsd).toBeGreaterThan(0)
    expect(over.checkShare).toBeCloseTo(turn.checkUsd / turn.jobUsd)
    expect(over.pass).toBe(false)
    expect(formatDemoResult(over)).toMatch(/Fact-check adds [\d.]+% to the map's own cost, limit 1%: FAIL/)
    expect((await runDemoSet(set([mapTurn], { maxCheckShare: 10 }), model, checker)).pass).toBe(true)
  })

  it('skips the rest once told to stop, and does not pass', async () => {
    let calls = 0
    const result = await runDemoSet(set([mapTurn, { say: 'Quiz me', expect: {} }]), new FakeModelAdapter(), new FakeModelAdapter(), { stop: () => calls++ > 0 })
    expect(result.turns).toHaveLength(1)
    expect(result.skipped).toBe(1)
    expect(result.pass).toBe(false)
  })
})
