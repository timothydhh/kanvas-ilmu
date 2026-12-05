import { MAX_QUESTIONS, PROMPT_FIELDS, type QuizContext } from './friend/prompt'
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
  /** The cheaper model for the fact-check (U14). Absent, like a provider with none: no check runs. */
  checker?: ModelAdapter
}

// What one image adds to a call's input, about a full-size image on a standard-resolution model.
const IMAGE_TOKENS = 1_600

/** A model that needs no network and no key: scripted outputs, checked against the request's schema like a real one. */
export class FakeModelAdapter implements ModelAdapter {
  readonly provider = null
  readonly model: string
  readonly vision: boolean
  readonly checker?: ModelAdapter
  /** Every call so far, for assertions. */
  readonly calls: { task: string; messages: ModelMessage[] }[] = []

  constructor(private readonly options: FakeModelOptions = {}) {
    this.model = options.model ?? 'fake'
    this.vision = options.vision ?? true
    if (options.checker) this.checker = options.checker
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
 * else after the node, with a check on the node when a source passage states PLANTED_ERROR,
 * 'friend' follows the Study Friend flows: a question, then a starter map for a goal, and Flow C's requests (see `fakeFriendTurn`),
 * 'read_image' writes out a short quiz that names the images it was sent, and empty text for a turn without any.
 * 'check' backs every statement but one that says WRONG (U14). In an answer, a sentence that says BEYOND isn't in the pages.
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
    // A source passage that states PLANTED_ERROR gets a check on the expanded node, as the outline does (C2.5).
    const planted = first.toLowerCase().includes(PLANTED_ERROR.says.toLowerCase())
    const checks = planted ? { checks: [{ node: 'expanded', case: 'likely_error', says: PLANTED_ERROR.says, alternative: PLANTED_ERROR.alternative, reference: PLANTED_ERROR.reference }] } : {}
    if (mode === 'deeper') return { nodes: [{ key: 'x1', title: `Detail: ${subject}` }, { key: 'x2', title: `Why ${subject} matters` }], ...checks }
    return { nodes: [{ key: 'x1', title: mode === 'example' ? `Example of ${subject}` : `${subject} is like…` }], ...checks }
  }

  // The term menu (LX10): an answer that names the term and the node, longer for `more`. The term itself is the card
  // for explain, more and compare; `ask` keeps nothing; `related` suggests two new ideas around the term.
  if (task === 'check' && /^Answer:$/m.test(first)) {
    const sentences = [...first.matchAll(/^(s\d+): (.*)$/gm)]
    return {
      checks: sentences.map(([, id, text]) =>
        /\bWRONG\b/.test(text) ? { id, verdict: 'contradicted', note: 'The pages say otherwise.' } : /\bBEYOND\b/.test(text) ? { id, verdict: 'beyond', note: 'The pages do not cover this.' } : { id, verdict: 'backed', note: '' },
      ),
    }
  }
  if (task === 'check') {
    // Every statement backed, unless it says WRONG: a stand-in for a statement the pages contradict.
    const statements = [...first.matchAll(/^(s\d+) \([^)]*\): (.*)$/gm)]
    return { checks: statements.map(([, id, text]) => (/\bWRONG\b/.test(text) ? { id, verdict: 'unsupported', note: 'The pages say otherwise.' } : { id, verdict: 'supported', note: '' })) }
  }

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
    return fakeFriendTurn(messages[messages.length - 1]?.content ?? '')
  }

  throw new ModelError('invalid_output', `the fake has no script for task ${task}`)
}

// Friend requests by their opening words, in English and Indonesian.
const ASKS = {
  next: /^(what('?s| should i (do|study|learn))? next|what now|next\b|apa selanjutnya|selanjutnya|habis ini apa)/i,
  open: /^(open|buka)\b/i,
  expand: /^(explain|go deeper|deeper|give me an example|example|jelaskan|jelasin|contoh|perdalam)/i,
  compare: /(?:difference between (.+?) and (.+?)|beda(?:nya)?(?: antara)? (.+?) (?:dan|sama|dengan) (.+?))[?.!]*$/i,
  quiz: /^(quiz|test me|kuis|tes aku|uji aku)/i,
  find: /^(where|find|di ?mana|cari)\b/i,
}
// Words that ask rather than name, dropped so what is left names the node.
const ASKING_WORDS =
  /\b(explain|simpler|simply|easier|deeper|more|depth|detail|give|me|an?|example|analogy|of|on|about|it|this|that|please|in|with|jelaskan|jelasin|contoh|lebih|sederhana|perdalam|dong|ini|itu|tentang|open|buka|the|brief|ringkasan)\b/gi

/**
 * Deterministic Study Friend turns. A file attached to the message is mapped, or explained when it can't be read;
 * a waiting upload takes "keep", "sources" or "replace" (FR10). "What next", "open", "explain", "difference between"
 * and "quiz me" pick those intents (FR7 to FR9), and a waiting quiz question takes any other message as its answer,
 * which the fake calls wrong unless the app graded it. A message starting with "where", "find", "di mana" or "cari"
 * is a find. Otherwise a goal with no question asked yet gets one, and the next turn builds a map for the first user
 * message since the last proposal.
 */
function fakeFriendTurn(prompt: string) {
  const json = <T>(label: string): T | undefined => {
    const raw = new RegExp(`^${label}:\\s*(.+)$`, 'm').exec(prompt)?.[1]
    return raw === undefined ? undefined : (JSON.parse(raw) as T)
  }
  const message = (json<string>(PROMPT_FIELDS.message) ?? '').trim()
  const named = (text: string) => text.replace(ASKING_WORDS, ' ').replace(/[?.!,]/g, ' ').replace(/\s+/g, ' ').trim()
  const query = (text: string) => (named(text) ? { query: named(text) } : {})

  const attached = json<{ readable: boolean }>(PROMPT_FIELDS.attached)
  if (attached) {
    return attached.readable
      ? { intent: 'map_file', reply: 'Reading your file now. I will map it next to your board, then ask how to merge the two.' }
      : { intent: 'answer', reply: "I couldn't read that file. Could you upload it as a PDF, slides or a text file?" }
  }
  if (json(PROMPT_FIELDS.upload)) {
    const merge = /keep|both|simpan|keduanya/i.test(message) ? 'keep' : /source|sumber/i.test(message) ? 'sources' : /replace|ganti/i.test(message) ? 'replace' : null
    if (merge) return { intent: 'merge', merge, reply: merge === 'keep' ? 'Keeping both maps.' : 'Here is a proposal. Check it before you accept.', missingReply: 'Nothing to change yet. Accept the new map first, or pick another option.' }
  }
  const compare = ASKS.compare.exec(message)
  if (compare) {
    const [a, b] = [compare[1] ?? compare[3], compare[2] ?? compare[4]]
    return { intent: 'compare', reply: `${a} and ${b} are easy to mix up. I made a note comparing them.`, query: a, compareWith: b, note: `${a} and ${b}: what each one is for, and where they differ.` }
  }
  if (ASKS.next.test(message)) {
    const next = json<{ node: string | null }>(PROMPT_FIELDS.next)
    return { intent: 'next', reply: next?.node ? `Next up: ${next.node}. Want to open its brief?` : 'Nothing left to start on this map. Nice work.' }
  }
  if (ASKS.open.test(message)) return { intent: 'open_brief', reply: 'Opening it.', ...query(message), missingReply: 'Which node? Select it or tell me its name.' }
  if (ASKS.expand.test(message)) {
    const mode = /simpl|easier|analog|like|sederhana|gampang/i.test(message) ? 'analogy' : /example|contoh/i.test(message) ? 'example' : 'deeper'
    return { intent: 'expand', mode, reply: 'Sure. Here are a few more cards for it.', ...query(message), missingReply: 'Which node? Select it or tell me its name.' }
  }
  const quiz = json<QuizContext>(PROMPT_FIELDS.quiz)
  if (ASKS.quiz.test(message) || (quiz && !ASKS.find.test(message))) {
    const selected = json<{ nodes: string[]; boxes: string[] }>(PROMPT_FIELDS.selected)
    const topic = /\b(?:on|about|tentang)\s+(.+?)[?.!]*$/i.exec(message)?.[1]
    const about = quiz ? quiz.topicsLeft[0] : (selected?.nodes[0] ?? (selected?.boxes[0] ? firstInBox(prompt, selected.boxes[0]) : undefined) ?? topic ?? json<{ node: string | null }>(PROMPT_FIELDS.next)?.node ?? 'this topic')
    const question = about && (!quiz || quiz.questionsLeft > 0) ? { about, q: `Which one is ${about} about?`, options: [`The idea of ${about}`.slice(0, 200), 'Something else'], answer: 0 } : undefined
    if (!quiz) return { intent: 'quiz', reply: "Let's go, one at a time.", ...(topic ? { query: topic } : {}), ...(question ? { question } : {}) }
    const correct = quiz.correct ?? false
    const grade = correct ? 'Right!' : `Not quite: it's "${quiz.rightAnswer}".`
    const end = question ? '' : ` That's the quiz: ${quiz.right + (correct ? 1 : 0)} of ${quiz.graded + 1} right.`
    return { intent: 'quiz', reply: `${grade}${end}`, ...(quiz.correct === null ? { correct } : {}), ...(question ? { question } : {}) }
  }
  if (ASKS.find.test(message)) {
    return { intent: 'find', reply: 'Here.', query: message, missingReply: "That isn't on your map yet. Want me to add it?" }
  }
  if (json<number>(PROMPT_FIELDS.questionsLeft) === MAX_QUESTIONS) {
    return { intent: 'clarify', reply: 'Happy to help. How much do you know about this already?', choices: { options: ['New to it', 'Know the basics', 'Just show me'], multi: false } }
  }
  let goal: string | null = null
  for (const line of prompt.split('\n')) {
    if (!line.startsWith('{"role":')) continue
    const m = JSON.parse(line) as { role: string; text: string; proposal?: boolean }
    if (m.role === 'friend' && m.proposal) goal = null
    else if (m.role === 'user' && goal === null) goal = m.text
  }
  return { intent: 'build_map', reply: 'Here is a starter map. Open the first card when you are ready.', goal: (goal ?? message).slice(0, 200) }
}

/** The first node title of a box, from the board outline's lines. */
function firstInBox(prompt: string, box: string): string | undefined {
  for (const line of prompt.split('\n')) {
    if (!line.startsWith('{"box":')) continue
    const b = JSON.parse(line) as { box: string | null; nodes: string[] }
    if (b.box === box) return b.nodes[0]
  }
  return undefined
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
