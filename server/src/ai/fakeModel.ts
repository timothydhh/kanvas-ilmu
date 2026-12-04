import { MAX_QUESTIONS, PROMPT_FIELDS } from './friend/prompt'
import type { ModelAdapter, ModelMessage, ModelResult, ModelUsage, StreamEnd, StructuredRequest } from './model'
import { ModelError, withUsage } from './model'
import { checkImages } from './vision/image'

/** Returns the raw output for one call. Throw a ModelError to simulate a provider failure. */
export type FakeScript = (call: { task: string; system: string; messages: ModelMessage[] }) => unknown

export interface FakeModelOptions {
  script?: FakeScript
  /** Wait this long on every call, so tests can abort mid-call. */
  delayMs?: number
  model?: string
  /** `streamJson` sends the output's JSON in pieces of this many characters. Default 64. */
  chunkChars?: number
  /** And waits this long before each piece, so tests can see work done before the output ends. */
  chunkDelayMs?: number
  /** Whether it reads images. Default true; false stands in for a provider without vision. */
  vision?: boolean
}

// What one image adds to a call's input, about a full-size image on a standard-resolution model.
const IMAGE_TOKENS = 1_600

/** A model that needs no network and no key: scripted outputs, checked against the request's schema like a real one. */
export class FakeModelAdapter implements ModelAdapter {
  readonly provider = null
  readonly model: string
  readonly vision: boolean
  /** Every call so far, for assertions. */
  readonly calls: { task: string; messages: ModelMessage[] }[] = []

  constructor(private readonly options: FakeModelOptions = {}) {
    this.model = options.model ?? 'fake'
    this.vision = options.vision ?? true
  }

  async generate<T>(request: StructuredRequest<T>): Promise<ModelResult<T>> {
    const { task, system, messages, schema, signal } = request
    this.checkImages(messages)
    this.calls.push({ task, messages: structuredClone(messages) })
    if (this.options.delayMs) await sleep(this.options.delayMs, signal)
    signal?.throwIfAborted()

    const raw = (this.options.script ?? defaultScript)({ task, system, messages })
    const usage = this.usageOf(request, raw)
    const parsed = schema.safeParse(raw)
    if (!parsed.success) throw new ModelError('invalid_output', `fake output for ${task} does not match the schema`, false, usage)
    return { output: parsed.data, usage }
  }

  /** Like a real stream, the pieces are not checked against the schema: the caller checks each one. */
  async *streamJson(request: StructuredRequest<unknown>): AsyncGenerator<string, StreamEnd, void> {
    const { task, system, messages, signal } = request
    this.checkImages(messages)
    this.calls.push({ task, messages: structuredClone(messages) })
    if (this.options.delayMs) await sleep(this.options.delayMs, signal)
    signal?.throwIfAborted()

    const raw = (this.options.script ?? defaultScript)({ task, system, messages })
    const text = JSON.stringify(raw) ?? ''
    const size = this.options.chunkChars ?? 64
    let at = 0
    try {
      for (; at < text.length; at += size) {
        if (this.options.chunkDelayMs) await sleep(this.options.chunkDelayMs, signal)
        signal?.throwIfAborted()
        yield text.slice(at, at + size)
      }
    } catch (err) {
      // Like a real provider, a stream cut part way still used what it sent.
      throw withUsage(err, this.usageOf(request, text.slice(0, at)))
    }
    return { usage: this.usageOf(request, raw), complete: true }
  }

  // The same limits as a real adapter. A model without vision refuses images loudly, where a real one might drop
  // them, so a caller that forgot to check `vision` fails its tests.
  private checkImages(messages: ModelMessage[]): void {
    if (!this.vision && messages.some((m) => m.images?.length)) throw new ModelError('input_unreadable', `${this.model} cannot read images`)
    checkImages(messages)
  }

  // Roughly 4 characters per token, so cost and eval numbers move when inputs grow. A string is output already sent.
  private usageOf({ system, messages }: StructuredRequest<unknown>, raw: unknown): ModelUsage {
    const chars = system.length + messages.reduce((sum, m) => sum + m.content.length, 0)
    const images = messages.reduce((sum, m) => sum + (m.images?.length ?? 0), 0)
    const out = typeof raw === 'string' ? raw : (JSON.stringify(raw) ?? '')
    return { model: this.model, tokensIn: Math.ceil(chars / 4) + images * IMAGE_TOKENS, tokensOut: Math.ceil(out.length / 4), costUsd: 0 }
  }
}

/**
 * A wrong fact the fake notices in material (C2.5), so tests and the eval cover discrepancy checks with no real model.
 * Material that states `says` gets a `likely_error` check on its "Key ideas" node, citing the page the fact is on.
 */
export const PLANTED_ERROR = {
  says: 'Water boils at 50 degrees Celsius at sea level.',
  alternative: 'At sea level, pure water boils at 100 degrees Celsius.',
  reference: 'Any general chemistry textbook',
}

/**
 * Deterministic answers for the tasks the skeleton runs:
 * 'outline' gives one box of five linked concepts named after the material, as a streamed map (C1.5),
 * with a check when the material states PLANTED_ERROR,
 * 'outline_boxes' gives the same five in two boxes, with links across them,
 * 'expand' gives two nodes for `deeper` and one otherwise, named after the highlighted passage when there is one,
 * else after the node,
 * 'friend' follows Study Friend flow A: one question for a new goal, then a starter map (see `fakeFriendTurn`),
 * 'read_image' writes out a short quiz that names the images it was sent, and empty text for a turn without any.
 */
export const defaultScript: FakeScript = ({ task, messages }) => {
  // The material is in the first turn; later turns are follow-ups such as a retry.
  const first = messages[0]?.content ?? ''
  const field = (name: string) => new RegExp(`^${name}:\\s*(.+)$`, 'm').exec(first)?.[1].trim()

  const named = () => (field('Topic') ?? first.replace(/^Material:\s*/, '').split('\n').find((l) => l.trim()) ?? 'Your material').slice(0, 60)
  const node = (i: number, t: string, links: { to: string; label: string }[] = []) => ({ key: `k${i}`, title: `${t}: ${named()}`, takeaway: `${t} for ${named()}.`, ...(links.length ? { links } : {}) })

  if (task === 'outline') {
    const checks = plantedCheck(first, 'k2')
    return {
      boxes: [
        {
          key: 'g1',
          name: named(),
          ...(checks ? { checks } : {}),
          nodes: [
            node(1, 'Overview', [{ to: 'k2', label: 'prerequisite of' }]),
            node(2, 'Key ideas', [
              { to: 'k3', label: 'prerequisite of' },
              { to: 'k5', label: 'used in' },
            ]),
            node(3, 'Worked example'),
            node(4, 'Common pitfalls', [{ to: 'k3', label: 'contrasts with' }]),
            node(5, 'Practice questions'),
          ],
        },
      ],
    }
  }

  if (task === 'outline_boxes') {
    return {
      boxes: [
        {
          key: 'b1',
          name: `${named()}: basics`,
          nodes: [
            node(1, 'Overview', [{ to: 'k2', label: 'prerequisite of' }]),
            // k5 is in the next box, so this link waits for it.
            node(2, 'Key ideas', [
              { to: 'k3', label: 'prerequisite of' },
              { to: 'k5', label: 'used in' },
            ]),
            node(3, 'Worked example'),
          ],
        },
        { key: 'b2', name: `${named()}: practice`, nodes: [node(4, 'Common pitfalls', [{ to: 'k3', label: 'contrasts with' }]), node(5, 'Practice questions')] },
      ],
    }
  }

  if (task === 'expand') {
    const subject = jsonString(field('Highlighted passage'))?.slice(0, 60) ?? field('Node') ?? 'this idea'
    const mode = field('Mode')
    if (mode === 'deeper') return { nodes: [{ key: 'x1', title: `Detail: ${subject}` }, { key: 'x2', title: `Why ${subject} matters` }] }
    return { nodes: [{ key: 'x1', title: mode === 'example' ? `Example of ${subject}` : `${subject} is like…` }] }
  }

  // The term menu (LX10): an answer that names the term and the node, longer for `more`. The term itself is the card
  // for explain, more and compare; `ask` keeps nothing; `related` suggests two new ideas around the term.
  if (task === 'term') {
    const term = jsonString(field('Term'))?.slice(0, 60) ?? 'this term'
    const node = field('Node') ?? 'this node'
    const card = (title: string, label = 'part of') => ({ title, takeaway: `${title}, as ${node} uses it.`, label })
    switch (field('Action')) {
      case 'more':
        return { answer: `${term} in depth: what it is and how it works in ${node}.\n\nWhy it matters here, with a short example.`, cards: [card(term)] }
      case 'compare': {
        const other = jsonString(field('Compare with'))?.slice(0, 60) ?? 'the other term'
        return { answer: `${term} and ${other} differ in what they do, and both matter for ${node}.`, cards: [card(term)] }
      }
      case 'ask':
        return { answer: `About ${term} in ${node}: ${jsonString(field('Question')) ?? 'that'} Here is the short answer.`, cards: [] }
      case 'related':
        return { answer: `Two ideas close to ${term}.`, cards: [card(`${term} in practice`, 'example of'), card(`Limits of ${term}`, 'used in')] }
      default:
        return { answer: `${term} is a key idea in ${node}. It names one part of how ${node} works.`, cards: [card(term)] }
    }
  }

  if (task === 'read_image') {
    // Says what it was shown, so a test can tell the image reached the model.
    const types = messages.flatMap((m) => m.images ?? []).map((i) => i.mediaType)
    if (!types.length) return { text: '' }
    return { text: [`Quiz read from ${types.length === 1 ? 'an image' : `${types.length} images`} (${types.join(', ')})`, '1. What do mitochondria make?', 'A. Energy', 'B. Proteins'].join('\n') }
  }

  if (task === 'friend') {
    // A Friend turn is built fresh each time, so the current prompt is the last message.
    const last = messages[messages.length - 1]?.content ?? ''
    const lastField = (name: string) => new RegExp(`^${name}:\\s*(.+)$`, 'm').exec(last)?.[1].trim()
    return fakeFriendTurn(last, String(JSON.parse(lastField(PROMPT_FIELDS.message) ?? '""')), lastField(PROMPT_FIELDS.questionsLeft))
  }

  throw new ModelError('invalid_output', `the fake has no script for task ${task}`)
}

/**
 * A message starting with "where", "find", "di mana" or "cari" is a find. Otherwise a goal with no question
 * asked yet gets one, and the next turn builds a map for the first user message since the last map.
 */
function fakeFriendTurn(prompt: string, message: string, questionsLeft: string | undefined) {
  if (/^(where|find|di ?mana|cari)\b/i.test(message.trim())) {
    return { intent: 'find', reply: 'Here.', query: message, missingReply: "That isn't on your map yet. Want me to add it?" }
  }
  if (questionsLeft === String(MAX_QUESTIONS)) {
    return { intent: 'clarify', reply: 'Happy to help. How much do you know about this already?', choices: { options: ['New to it', 'Know the basics', 'Just show me'], multi: false } }
  }
  let goal: string | null = null
  for (const line of prompt.split('\n')) {
    if (!line.startsWith('{"role":')) continue
    const m = JSON.parse(line) as { role: string; text: string; map?: boolean }
    if (m.role === 'friend' && m.map) goal = null
    else if (m.role === 'user' && goal === null) goal = m.text
  }
  return { intent: 'build_map', reply: 'Here is a starter map. Open the first card when you are ready.', goal: (goal ?? message).slice(0, 200) }
}

/** A check on `node` when the material states PLANTED_ERROR, with the page or slide whose marker comes before it. */
function plantedCheck(material: string, node: string) {
  const at = material.toLowerCase().indexOf(PLANTED_ERROR.says.toLowerCase())
  if (at < 0) return null
  const markers = [...material.slice(0, at).matchAll(/\[(?:page|slide) (\d+)\]/g)]
  const page = markers.length ? Number(markers[markers.length - 1][1]) : undefined
  return [{ node, case: 'likely_error', says: PLANTED_ERROR.says, alternative: PLANTED_ERROR.alternative, reference: PLANTED_ERROR.reference, ...(page ? { page } : {}) }]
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
