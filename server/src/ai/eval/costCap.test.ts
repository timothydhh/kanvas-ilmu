import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { FakeModelAdapter } from '../fakeModel'
import { ModelError, type ModelAdapter, type StructuredRequest } from '../model'
import { Budget, CappedModel } from './costCap'
import { formatResult, runEvalSet } from './run'
import type { EvalSet } from './evalSet'

const request: StructuredRequest<{ ok: boolean }> = { task: 'test', system: 's', messages: [{ role: 'user', content: 'hi' }], schema: z.object({ ok: z.boolean() }) }
const usage = (costUsd?: number) => ({ model: 'm', tokensIn: 1, tokensOut: 1, ...(costUsd === undefined ? {} : { costUsd }) })

/** An adapter whose every call costs `cost` (undefined: no price). */
function stub(cost: number | undefined): ModelAdapter & { calls: number } {
  return {
    provider: 'anthropic',
    model: 'stub',
    calls: 0,
    async generate<T>() {
      this.calls++
      return { output: { ok: true } as T, usage: usage(cost) }
    },
  }
}

/** The fake model, charging `cost` per call, so whole jobs run through the cap. */
function pricedFake(cost: number): ModelAdapter {
  const fake = new FakeModelAdapter()
  return {
    provider: 'anthropic',
    model: 'priced-fake',
    async generate<T>(r: StructuredRequest<T>) {
      const result = await fake.generate(r)
      return { ...result, usage: { ...result.usage, costUsd: cost } }
    },
    async *streamJson(r: StructuredRequest<unknown>) {
      const end = yield* fake.streamJson(r)
      return { ...end, usage: { ...end.usage, costUsd: cost } }
    },
  }
}

describe('CappedModel', () => {
  it('stops calling the model once the budget is spent', async () => {
    const inner = stub(0.3)
    const budget = new Budget(0.5)
    const model = new CappedModel(inner, budget)
    await model.generate(request)
    await model.generate(request) // 0.3 is under the cap, so this one still runs
    expect(budget.spentUsd).toBeCloseTo(0.6)
    expect(budget.reached).toBe(true)
    await expect(model.generate(request)).rejects.toThrow('The eval reached its $0.50 cost cap.')
    expect(inner.calls).toBe(2)
  })

  it('counts what a failed call had spent', async () => {
    const budget = new Budget(1)
    const failing: ModelAdapter = {
      provider: 'anthropic',
      model: 'stub',
      generate: () => Promise.reject(new ModelError('invalid_output', 'cut off', false, usage(0.4))),
    }
    await expect(new CappedModel(failing, budget).generate(request)).rejects.toThrow('cut off')
    expect(budget.spentUsd).toBeCloseTo(0.4)
  })

  it('stops after a call that reported no price, since the cap could not hold', async () => {
    const budget = new Budget(100)
    const model = new CappedModel(stub(undefined), budget)
    await model.generate(request)
    expect(budget.unpriced).toBe('m')
    await expect(model.generate(request)).rejects.toThrow('No price is known for m')
  })

  it('streams only when the inner model streams, and counts a streamed call', async () => {
    expect(new CappedModel(stub(0), new Budget(1)).streamJson).toBeUndefined()

    const budget = new Budget(1)
    const model = new CappedModel(pricedFake(0.25), budget)
    const stream = model.streamJson!({ ...request, task: 'outline' })
    let end = await stream.next()
    while (!end.done) end = await stream.next()
    expect(end.value.complete).toBe(true)
    expect(budget.spentUsd).toBeCloseTo(0.25)
  })

  it('shares one budget between models', async () => {
    const budget = new Budget(0.5)
    const a = vi.fn()
    await new CappedModel(stub(0.3), budget).generate(request)
    await new CappedModel(stub(0.3), budget).generate(request)
    await expect(new CappedModel({ ...stub(0.3), generate: a }, budget).generate(request)).rejects.toThrow(/cost cap/)
    expect(a).not.toHaveBeenCalled()
  })
})

describe('a capped eval run', () => {
  it('leaves out the cases after the cap and says so', async () => {
    const set: EvalSet = {
      name: 'capped',
      cases: ['one', 'two', 'three'].map((id) => ({ id, board: 'empty', request: { kind: 'generate_map', input: { kind: 'topic', topic: 'Optics' } }, expect: { maxDuplicateRate: 0 } })),
    }
    const budget = new Budget(0.15)
    const result = await runEvalSet(set, new CappedModel(pricedFake(0.1), budget), { stop: () => budget.reached })
    expect(result.cases.map((c) => c.id)).toEqual(['one', 'two'])
    expect(result.skipped).toBe(1)
    expect(formatResult(result)).toContain('Total: 2/2 passed, 1 not run,')
  })
})
