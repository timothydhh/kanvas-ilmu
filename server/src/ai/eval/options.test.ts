import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeModelAdapter } from '../fakeModel'
import type { AdapterFactory } from '../gateway'
import { CappedModel } from './costCap'
import { DEFAULT_MAX_COST_USD, parseEvalArgs } from './options'

const KEY = { ANTHROPIC_API_KEY: 'sk-test' }

/** Records what the CLI asked the adapter factory for, without calling any provider. */
function recorder() {
  const made: Parameters<AdapterFactory>[0][] = []
  const factory: AdapterFactory = (o) => {
    made.push(o)
    return new FakeModelAdapter({ model: o.model })
  }
  return { made, adapters: { anthropic: factory } }
}

describe('parseEvalArgs', () => {
  it('runs the fake model, with no budget, when no --model is given', () => {
    const options = parseEvalArgs(['a.json', '--files', 'course'], {})
    expect(options.models).toHaveLength(1)
    expect(options.models[0]).toBeInstanceOf(FakeModelAdapter)
    expect(options.budget).toBeNull()
    expect(options.sets).toEqual([path.resolve('a.json')])
    expect(options.filesDir).toBe(path.resolve('course'))
  })

  it('builds one capped adapter per --model, sharing one budget', () => {
    const { made, adapters } = recorder()
    const options = parseEvalArgs(['--model', 'anthropic:claude-opus-5-5', '--model', 'anthropic:claude-haiku-5-5', '--effort', 'low'], KEY, adapters)
    expect(options.models.map((m) => m.model)).toEqual(['claude-opus-5-5', 'claude-haiku-5-5'])
    expect(options.models.every((m) => m instanceof CappedModel)).toBe(true)
    expect(made).toEqual([
      { model: 'claude-opus-5-5', apiKey: 'sk-test', effort: 'low' },
      { model: 'claude-haiku-5-5', apiKey: 'sk-test', effort: 'low' },
    ])
    expect(options.budget?.maxUsd).toBe(DEFAULT_MAX_COST_USD)
    expect(options.banner).toBe('Real-model run: anthropic:claude-opus-5-5, anthropic:claude-haiku-5-5 at effort low, stopping at $5.00.')
  })

  it('takes the effort from AI_EFFORT, as the server does, and a cap from --max-cost', () => {
    const { made, adapters } = recorder()
    const options = parseEvalArgs(['--model', 'anthropic:claude-sonnet-5-5', '--max-cost', '20'], { ...KEY, AI_EFFORT: 'high' }, adapters)
    expect(made[0].effort).toBe('high')
    expect(options.budget?.maxUsd).toBe(20)
  })

  it('builds the fact-check model only when a set asks for it, on the same budget, at low effort', () => {
    const { made, adapters } = recorder()
    const options = parseEvalArgs(['--model', 'anthropic:claude-opus-5-5'], KEY, adapters)
    expect(made.map((m) => m.model)).toEqual(['claude-opus-5-5'])
    const checker = options.checkerFor(options.models[0])
    expect(checker).toBeInstanceOf(CappedModel)
    expect(checker?.model).toBe('claude-haiku-5-5')
    expect(options.checkerFor(options.models[0])).toBe(checker)
    expect(made).toEqual([
      { model: 'claude-opus-5-5', apiKey: 'sk-test', effort: 'medium' },
      { model: 'claude-haiku-5-5', apiKey: 'sk-test', effort: 'low' },
    ])
    expect(parseEvalArgs(['--model', 'anthropic:claude-opus-5-5'], { ...KEY, AI_MODEL_CHECK: 'off' }, adapters).checkerFor(options.models[0])).toBeNull()
    expect(parseEvalArgs([], {}).checkerFor(new FakeModelAdapter())).toBeInstanceOf(FakeModelAdapter)
  })

  it('says which key to set when it is missing', () => {
    expect(() => parseEvalArgs(['--model', 'anthropic:claude-opus-5-5'], {})).toThrow('Set ANTHROPIC_API_KEY in server/.env to run anthropic:claude-opus-5-5.')
  })

  it('rejects options that cannot run', () => {
    const { adapters } = recorder()
    expect(() => parseEvalArgs(['--effort', 'low'], {})).toThrow('--effort and --max-cost only apply with --model')
    expect(() => parseEvalArgs(['--model', 'anthropic:claude-opus-5-5', '--max-cost', '0'], KEY, adapters)).toThrow(/--max-cost must be a number/)
    expect(() => parseEvalArgs(['--model', 'anthropic:claude-opus-5-5', '--max-cost', 'lots'], KEY, adapters)).toThrow(/--max-cost must be a number/)
    expect(() => parseEvalArgs(['--model', 'anthropic:claude-opus-5-5', '--effort', 'huge'], KEY, adapters)).toThrow(/AI_EFFORT must be one of/)
    expect(() => parseEvalArgs(['--model', 'claude-opus-5-5'], KEY, adapters)).toThrow(/is not a model/)
    expect(() => parseEvalArgs(['--model', 'openai:gpt-x'], { OPENAI_API_KEY: 'k' }, adapters)).toThrow("There is no openai adapter yet, so openai:gpt-x can't run.")
    expect(() => parseEvalArgs(['--modle', 'x'], {})).toThrow(/Unknown option/)
  })
})
