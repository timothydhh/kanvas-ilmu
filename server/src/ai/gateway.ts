import type { AiJobKind, AiJobRequest } from '../../../src/shared/ai'
import { HttpError } from '../errors'
import type { ModelAdapter, StreamEnd, StructuredRequest } from './model'
import type { AiCaller, KeysPort, Provider } from './ports'
import { AnthropicAdapter, checkAnthropicKey, type Effort } from './providers/anthropic'
import { checkOpenAiKey, OpenAiAdapter } from './providers/openai'
import type { KeyChecker } from './keyCheck'

export interface ModelRef {
  provider: Provider
  model: string
}

export interface GatewayConfig {
  default: ModelRef
  /** Per job kind, e.g. a cheaper model for `expand_node`. */
  byKind: Partial<Record<AiJobKind, ModelRef>>
  /** Platform keys. A caller's own key (BYOK) wins over these. */
  platformKeys: Partial<Record<Provider, string>>
  effort: Effort
  /** Per model task, e.g. a lower effort for `outline` so a map's first node comes sooner (C1.5). */
  effortByTask?: Partial<Record<ModelTask, Effort>>
}

export type AdapterFactory = (options: { model: string; apiKey: string; effort: Effort }) => ModelAdapter

export const PROVIDERS: readonly Provider[] = ['anthropic', 'openai', 'gemini', 'openrouter', 'ollama']
const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
export const JOB_KINDS: readonly AiJobKind[] = ['generate_map', 'expand_node', 'import_markdown', 'chat', 'explain_term']
/**
 * The model calls a job makes. `outline` draws a map, also the starter map from a Friend goal; `friend` is the Friend's turn;
 * `term` answers the term menu (LX10).
 */
export const MODEL_TASKS = ['outline', 'expand', 'friend', 'term'] as const
export type ModelTask = (typeof MODEL_TASKS)[number]
export const DEFAULT_MODEL: ModelRef = { provider: 'anthropic', model: 'claude-opus-5-5' }

export const DEFAULT_ADAPTERS: Partial<Record<Provider, AdapterFactory>> = {
  anthropic: (o) => new AnthropicAdapter(o),
  openai: (o) => new OpenAiAdapter(o),
}

/** BYOK key checks for POST /ai/keys/test: a provider with an adapter has one. */
export const DEFAULT_KEY_CHECKERS: Partial<Record<Provider, KeyChecker>> = {
  anthropic: checkAnthropicKey,
  openai: checkOpenAiKey,
}

/** "anthropic:claude-opus-5-5". Splits on the first colon, since some model ids contain one. */
export function parseModelRef(value: string): ModelRef {
  const at = value.indexOf(':')
  const provider = value.slice(0, at) as Provider
  const model = value.slice(at + 1).trim()
  if (at < 1 || !PROVIDERS.includes(provider) || !model) {
    throw new Error(`"${value}" is not a model; use provider:model, with provider one of ${PROVIDERS.join(', ')}`)
  }
  return { provider, model }
}

/**
 * Reads AI_MODEL, AI_MODEL_<KIND> (e.g. AI_MODEL_EXPAND_NODE), AI_EFFORT, AI_EFFORT_<TASK> (e.g. AI_EFFORT_OUTLINE)
 * and <PROVIDER>_API_KEY.
 * Throws on a malformed value, so a typo fails at startup instead of on the first job.
 */
export function gatewayConfigFromEnv(env: Record<string, string | undefined>): GatewayConfig {
  const byKind: GatewayConfig['byKind'] = {}
  for (const kind of JOB_KINDS) {
    const value = env[`AI_MODEL_${kind.toUpperCase()}`]
    if (value) byKind[kind] = parseModelRef(value)
  }
  const platformKeys: GatewayConfig['platformKeys'] = {}
  for (const provider of PROVIDERS) {
    const key = env[`${provider.toUpperCase()}_API_KEY`]
    if (key) platformKeys[provider] = key
  }
  const effort = parseEffort('AI_EFFORT', env.AI_EFFORT ?? 'medium')
  const effortByTask: NonNullable<GatewayConfig['effortByTask']> = {}
  for (const task of MODEL_TASKS) {
    const name = `AI_EFFORT_${task.toUpperCase()}`
    if (env[name]) effortByTask[task] = parseEffort(name, env[name])
  }
  return { default: env.AI_MODEL ? parseModelRef(env.AI_MODEL) : DEFAULT_MODEL, byKind, platformKeys, effort, effortByTask }
}

function parseEffort(name: string, value: string): Effort {
  if (!EFFORTS.includes(value as Effort)) throw new Error(`${name} must be one of ${EFFORTS.join(', ')}`)
  return value as Effort
}

export interface ModelRouter {
  /** Resolves before the stream starts, so a missing key is a plain HTTP error. */
  forJob(caller: AiCaller, request: AiJobRequest): Promise<ModelAdapter>
}

export function isModelRouter(value: ModelAdapter | ModelRouter): value is ModelRouter {
  return 'forJob' in value
}

/** For jobs that call no model (Markdown import). Calling it is a bug. */
export const NO_MODEL: ModelAdapter = {
  provider: null,
  model: 'none',
  generate() {
    throw new Error('this job does not use a model')
  },
}

/**
 * The model a job runs on: the one the request picked, else the one set for its kind, else the default.
 * Null for a job that calls no model. The quota check uses it too, so both agree on whose key a job spends.
 */
export function modelRefFor(config: GatewayConfig, request: { kind: AiJobKind; model?: ModelRef }): ModelRef | null {
  if (request.kind === 'import_markdown') return null
  return request.model ?? config.byKind[request.kind] ?? config.default
}

export function createModelRouter(deps: {
  config: GatewayConfig
  keys: KeysPort
  adapters?: Partial<Record<Provider, AdapterFactory>>
}): ModelRouter {
  const { config, keys } = deps
  const adapters = deps.adapters ?? DEFAULT_ADAPTERS
  const configured = [config.default, ...Object.values(config.byKind)]
  const isConfigured = (ref: ModelRef) => configured.some((c) => c.provider === ref.provider && c.model === ref.model)

  return {
    async forJob(caller, request) {
      const ref = modelRefFor(config, request)
      if (!ref) return NO_MODEL
      const choice = request.model
      const factory = adapters[ref.provider]
      if (!factory) throw new HttpError('invalid_input', `${ref.provider} models are not supported yet`)

      const ownKey = await keys.providerKey(caller, ref.provider)
      // On the platform's key, only the models we chose to pay for.
      if (choice && !ownKey && !isConfigured(choice)) {
        throw new HttpError('forbidden', `${choice.provider} ${choice.model} needs your own API key`)
      }
      const apiKey = ownKey ?? config.platformKeys[ref.provider]
      if (!apiKey) {
        throw choice
          ? new HttpError('invalid_input', `add your own ${choice.provider} API key to use ${choice.model}`)
          : new HttpError('internal', 'AI is not configured on this server')
      }
      return withTaskEffort(factory, { model: ref.model, apiKey }, config.effort, config.effortByTask ?? {})
    },
  }
}

/**
 * The adapter for a job. When some task has its own effort, each call goes to an adapter built with that task's
 * effort, so the Friend's reply and the map it starts can think for different lengths of time in one job.
 */
function withTaskEffort(
  factory: AdapterFactory,
  options: { model: string; apiKey: string },
  effort: Effort,
  byTask: Partial<Record<ModelTask, Effort>>,
): ModelAdapter {
  const main = factory({ ...options, effort })
  if (Object.values(byTask).every((e) => e === effort)) return main
  const built = new Map<Effort, ModelAdapter>([[effort, main]])
  const pick = (task: string): ModelAdapter => {
    const want = byTask[task as ModelTask] ?? effort
    let adapter = built.get(want)
    if (!adapter) built.set(want, (adapter = factory({ ...options, effort: want })))
    return adapter
  }
  return {
    provider: main.provider,
    model: main.model,
    // Lost here, an image job would be refused as if the model were blind (C2.4).
    ...(main.vision ? { vision: true } : {}),
    generate: <T>(request: StructuredRequest<T>) => pick(request.task).generate(request),
    // Only when the adapter streams: jsonText checks for streamJson to decide how to call.
    ...(main.streamJson
      ? { streamJson: (request: StructuredRequest<unknown>): AsyncGenerator<string, StreamEnd, void> => pick(request.task).streamJson!(request) }
      : {}),
  }
}
