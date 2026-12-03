import type { ModelAdapter, ModelMessage, ModelResult, StructuredRequest } from './model'
import { ModelError } from './model'

/** Returns the raw output for one call. Throw a ModelError to simulate a provider failure. */
export type FakeScript = (call: { task: string; system: string; messages: ModelMessage[] }) => unknown

export interface FakeModelOptions {
  script?: FakeScript
  /** Wait this long on every call, so tests can abort mid-call. */
  delayMs?: number
  model?: string
}

/** A model that needs no network and no key: scripted outputs, checked against the request's schema like a real one. */
export class FakeModelAdapter implements ModelAdapter {
  readonly provider = null
  readonly model: string
  /** Every call so far, for assertions. */
  readonly calls: { task: string; messages: ModelMessage[] }[] = []

  constructor(private readonly options: FakeModelOptions = {}) {
    this.model = options.model ?? 'fake'
  }

  async generate<T>(request: StructuredRequest<T>): Promise<ModelResult<T>> {
    const { task, system, messages, schema, signal } = request
    this.calls.push({ task, messages: structuredClone(messages) })
    if (this.options.delayMs) await sleep(this.options.delayMs, signal)
    signal?.throwIfAborted()

    const raw = (this.options.script ?? defaultScript)({ task, system, messages })
    const chars = system.length + messages.reduce((sum, m) => sum + m.content.length, 0)
    // Roughly 4 characters per token, so cost and eval numbers move when inputs grow.
    const usage = { model: this.model, tokensIn: Math.ceil(chars / 4), tokensOut: Math.ceil((JSON.stringify(raw) ?? '').length / 4), costUsd: 0 }
    const parsed = schema.safeParse(raw)
    if (!parsed.success) throw new ModelError('invalid_output', `fake output for ${task} does not match the schema`, false, usage)
    return { output: parsed.data, usage }
  }
}

/**
 * Deterministic answers for the tasks the skeleton runs:
 * 'outline' gives one box of five linked concepts named after the material,
 * 'expand' gives two nodes for `deeper` and one otherwise, named after the highlighted passage when there is one,
 * else after the node.
 */
export const defaultScript: FakeScript = ({ task, messages }) => {
  // The material is in the first turn; later turns are follow-ups such as a retry.
  const first = messages[0]?.content ?? ''
  const field = (name: string) => new RegExp(`^${name}:\\s*(.+)$`, 'm').exec(first)?.[1].trim()

  if (task === 'outline') {
    const subject = (field('Topic') ?? first.replace(/^Material:\s*/, '').split('\n').find((l) => l.trim()) ?? 'Your material').slice(0, 60)
    const titles = ['Overview', 'Key ideas', 'Worked example', 'Common pitfalls', 'Practice questions']
    return {
      groups: [{ key: 'g1', name: subject }],
      nodes: titles.map((t, i) => ({ key: `k${i + 1}`, title: `${t}: ${subject}`, takeaway: `${t} for ${subject}.`, group: 'g1' })),
      edges: [
        { from: 'k1', to: 'k2', label: 'prerequisite of' },
        { from: 'k2', to: 'k3', label: 'prerequisite of' },
        { from: 'k4', to: 'k3', label: 'contrasts with' },
        { from: 'k2', to: 'k5', label: 'used in' },
      ],
    }
  }

  if (task === 'expand') {
    const subject = jsonString(field('Highlighted passage'))?.slice(0, 60) ?? field('Node') ?? 'this idea'
    const mode = field('Mode')
    if (mode === 'deeper') return { nodes: [{ key: 'x1', title: `Detail: ${subject}` }, { key: 'x2', title: `Why ${subject} matters` }] }
    return { nodes: [{ key: 'x1', title: mode === 'example' ? `Example of ${subject}` : `${subject} is like…` }] }
  }

  throw new ModelError('invalid_output', `the fake has no script for task ${task}`)
}

/** The passage line holds a JSON string; anything else reads as no passage. */
function jsonString(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  try {
    const value: unknown = JSON.parse(raw)
    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })
}
