import path from 'node:path'
import { parseArgs } from 'node:util'
import { FakeModelAdapter } from '../fakeModel'
import { CHECK_EFFORT, DEFAULT_ADAPTERS, gatewayConfigFromEnv, parseModelRef, type AdapterFactory } from '../gateway'
import type { ModelAdapter } from '../model'
import type { Provider } from '../ports'
import { Budget, CappedModel } from './costCap'

/** A real-model run stops here unless --max-cost says otherwise. */
export const DEFAULT_MAX_COST_USD = 5

export interface EvalOptions {
  /** Set files named on the command line, as absolute paths. Empty means the default sets. */
  sets: string[]
  /** --files: a folder whose files each become one map case. */
  filesDir: string | null
  /** The fake model when no --model is given, else one capped adapter per --model. */
  models: ModelAdapter[]
  /** Only for a real-model run. */
  budget: Budget | null
  /** One line describing a real-model run, printed before it starts. */
  banner: string | null
  /**
   * The fact-check model for one of `models`, as the server picks it (AI_MODEL_CHECK, Haiku for Anthropic), on the
   * same budget. Built on first use, so sets that don't fact-check never make one. Null when the provider has none.
   */
  checkerFor: (model: ModelAdapter) => ModelAdapter | null
}

/**
 * npm run eval [set.json ...] [--files <dir>] [--model provider:model ...] [--effort level] [--max-cost usd]
 * Throws with a message for the user when an option is wrong or a key is missing.
 */
export function parseEvalArgs(args: string[], env: Record<string, string | undefined>, adapters: Partial<Record<Provider, AdapterFactory>> = DEFAULT_ADAPTERS): EvalOptions {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      model: { type: 'string', multiple: true },
      effort: { type: 'string' },
      'max-cost': { type: 'string' },
      files: { type: 'string' },
    },
  })
  const sets = positionals.map((f) => path.resolve(f))
  const filesDir = values.files ? path.resolve(values.files) : null

  if (!values.model?.length) {
    if (values.effort || values['max-cost']) throw new Error('--effort and --max-cost only apply with --model')
    return { sets, filesDir, models: [new FakeModelAdapter()], budget: null, banner: null, checkerFor: () => new FakeModelAdapter() }
  }

  // The gateway's own reader, so keys and effort follow the same rules as the server.
  const config = gatewayConfigFromEnv(values.effort ? { ...env, AI_EFFORT: values.effort } : env)
  const maxUsd = values['max-cost'] === undefined ? DEFAULT_MAX_COST_USD : Number(values['max-cost'])
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error('--max-cost must be a number of US dollars above 0, e.g. --max-cost 20')

  const budget = new Budget(maxUsd)
  const providerOf = new Map<ModelAdapter, Provider>()
  const models = values.model.map((value) => {
    const ref = parseModelRef(value)
    const make = adapters[ref.provider]
    if (!make) throw new Error(`There is no ${ref.provider} adapter yet, so ${value} can't run.`)
    const apiKey = config.platformKeys[ref.provider]
    if (!apiKey) throw new Error(`Set ${ref.provider.toUpperCase()}_API_KEY in server/.env to run ${value}.`)
    const model = new CappedModel(make({ model: ref.model, apiKey, effort: config.effort }), budget)
    providerOf.set(model, ref.provider)
    return model
  })
  const banner = `Real-model run: ${values.model.join(', ')} at effort ${config.effort}, stopping at $${maxUsd.toFixed(2)}.`
  const checkers = new Map<string, ModelAdapter | null>()
  const checkerFor = (model: ModelAdapter): ModelAdapter | null => {
    const provider = providerOf.get(model)
    if (!provider) return null
    if (!checkers.has(provider)) {
      const checkModel = config.checkModels?.[provider]
      const make = adapters[provider]
      const apiKey = config.platformKeys[provider]
      checkers.set(provider, checkModel && make && apiKey ? new CappedModel(make({ model: checkModel, apiKey, effort: CHECK_EFFORT }), budget) : null)
    }
    return checkers.get(provider) ?? null
  }
  return { sets, filesDir, models, budget, banner, checkerFor }
}
