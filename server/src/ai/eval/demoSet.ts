import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { AiStreamEvent, AssistantRequest } from '../../../../src/shared/ai'
import { applyOps } from '../../../../src/shared/ops'
import type { Id } from '../../../../src/shared/types'
import { prepareAssistant, streamAssistant } from '../assistant/run'
import { describeIssues } from '../jobSchema'
import { MemoryAiPorts } from '../memoryPorts'
import { usageOfError, type ModelAdapter, type ModelResult, type StreamEnd, type StructuredRequest } from '../model'
import { textPdf } from './textPdf'

/**
 * Demo sets (U11, U14): a scripted chat-window session on a course PDF, run through the same server code as
 * `POST /ai/assistant` on in-memory ports. Each turn checks what the chat would show: the route, a map whose nodes
 * all have a source, the fact-check, the answer's page chips, a quiz question, the grading. The fact-check runs
 * on the cheap check model, and its share of a map's cost is checked against `maxCheckShare`. Needs a real model:
 * the fake one can't read the file or answer about it.
 */

const ExpectSchema = z.strictObject({
  /** The routing rule the message takes, e.g. "explain" (see assistant/route.ts). */
  route: z.string().min(1).optional(),
  /** Every proposed node has a source or is marked general knowledge. */
  sourced: z.literal(true).optional(),
  /** A fact_check event came. */
  factCheck: z.literal(true).optional(),
  /** The answer cites a page of the file. */
  fileSources: z.literal(true).optional(),
  /** Friend offered choices, e.g. a quiz question. */
  choices: z.literal(true).optional(),
  /** Friend sent an action of this kind, e.g. "set_mastery" for a graded answer. */
  action: z.string().min(1).optional(),
})

const TurnSchema = z
  .strictObject({
    say: z.string().min(1).optional(),
    /** Answers the last choices with the first option matching this pattern (case ignored), else the first option. */
    pick: z.string().min(1).optional(),
    /** Attach the file to this message. */
    attach: z.boolean().default(false),
    /** Accept this turn's proposal, as the chat window's Accept does, so later turns see the map. */
    accept: z.boolean().default(false),
    expect: ExpectSchema.default({}),
  })
  .refine((t) => (t.say === undefined) !== (t.pick === undefined), 'a turn has either "say" or "pick"')

export const DemoSetSchema = z.strictObject({
  name: z.string().min(1),
  kind: z.literal('demo'),
  description: z.string().optional(),
  /** The course file, one string per page; the first line of each page is its heading. */
  file: z.strictObject({ name: z.string().regex(/\.pdf$/i, 'a .pdf name'), pages: z.array(z.string().min(1).max(4000)).min(1).max(30) }),
  /** Most the fact-check may add to a map's own cost, as a share: 0.3 is 30%. */
  maxCheckShare: z.number().min(0).max(10).default(0.3),
  turns: z.array(TurnSchema).min(1).max(12),
})
export type DemoSet = z.infer<typeof DemoSetSchema>
type Turn = DemoSet['turns'][number]

export function isDemoSetFile(file: string): boolean {
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return typeof data === 'object' && data !== null && (data as { kind?: unknown }).kind === 'demo'
  } catch {
    return false
  }
}

export function loadDemoSet(file: string): DemoSet {
  const parsed = DemoSetSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  if (!parsed.success) throw new Error(`${file} is not a valid demo set: ${describeIssues(parsed.error)}`)
  return parsed.data
}

export interface DemoTurnResult {
  said: string
  route: string | null
  ms: number
  /** The job's own model calls, then the fact-check's. */
  jobUsd: number
  checkUsd: number
  costUsd: number
  /** What the chat would show, in a few words. */
  note: string
  problems: string[]
  pass: boolean
}

export interface DemoSetResult {
  set: string
  model: string
  checker: string | null
  turns: DemoTurnResult[]
  /** Check cost over the map's own cost, on the turns that made a fact-checked map. Null when none did or nothing was priced. */
  checkShare: number | null
  maxCheckShare: number
  /** Turns left out because the run was told to stop, e.g. at its cost cap. */
  skipped: number
  pass: boolean
}

const BOARD_ID = 'demo-board'
const USER = { id: 'demo-user' }
const FILE_ID = 'demo-file'

/** The option a `pick` turn sends. */
export function pickChoice(options: readonly string[], pattern: string): string | null {
  const re = new RegExp(pattern, 'i')
  return options.find((o) => re.test(o)) ?? options[0] ?? null
}

export async function runDemoSet(set: DemoSet, model: ModelAdapter, checker: ModelAdapter | null, options: { stop?: () => boolean } = {}): Promise<DemoSetResult> {
  const spent = { job: 0, check: 0 }
  const metered = { ...meter(model, (usd) => (spent.job += usd)), ...(checker ? { checker: meter(checker, (usd) => (spent.check += usd)) } : {}) }
  const ports = new MemoryAiPorts()
  ports.addBoard(BOARD_ID, { snapshot: { clusters: [], nodes: [], edges: [] }, version: 0, members: { [USER.id]: 'owner' } })
  const bytes = textPdf(set.file.pages)
  ports.addFile({ id: FILE_ID, name: set.file.name, mimeType: 'application/pdf', bytes, readers: [USER.id] })

  const turns: DemoTurnResult[] = []
  let conversationId: Id | null = null
  let choices: string[] = []
  const map = { job: 0, check: 0 }
  let skipped = 0
  for (const turn of set.turns) {
    if (options.stop?.()) {
      skipped++
      continue
    }
    const said = turn.say ?? pickChoice(choices, turn.pick!)
    if (said === null) {
      turns.push(result('(no choices to pick from)', null, 0, { job: 0, check: 0 }, '', ['the last turn offered no choices']))
      continue
    }
    const before = { ...spent }
    const started = performance.now()
    const events: AiStreamEvent[] = []
    let route: string | null = null
    const problems: string[] = []
    try {
      const board = await ports.boards.get(USER, BOARD_ID)
      const request: AssistantRequest = { boardId: BOARD_ID, baseVersion: board.version, message: said, conversationId, ...(turn.attach ? { fileIds: [FILE_ID] } : {}) }
      const prepared = await prepareAssistant(USER, request, ports)
      route = prepared.route.rule
      for await (const e of streamAssistant(prepared, undefined, { ports, model: metered, logError: () => {} })) events.push(e)
    } catch (err) {
      problems.push(`failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    const used = { job: spent.job - before.job, check: spent.check - before.check }
    problems.push(...check(turn, route, events))

    const job = events.find((e) => e.type === 'job')
    if (job?.type === 'job' && job.conversationId) conversationId = job.conversationId
    const offered = events.find((e) => e.type === 'choices')
    choices = offered?.type === 'choices' ? offered.options.map((o) => o.label) : []
    const batch = doneBatch(events)
    if (batch && events.some((e) => e.type === 'fact_check')) {
      map.job += used.job
      map.check += used.check
    }
    if (turn.accept) {
      if (batch) {
        const board = await ports.boards.get(USER, BOARD_ID)
        ports.setBoard(BOARD_ID, applyOps(board.snapshot, batch.ops), board.version + 1)
      } else problems.push('nothing to accept')
    }
    turns.push(result(said, route, performance.now() - started, used, noteOf(events), problems))
  }

  const checkShare = map.job > 0 && map.check > 0 ? map.check / map.job : null
  const pass = !skipped && turns.every((t) => t.pass) && (checkShare === null || checkShare <= set.maxCheckShare)
  return { set: set.name, model: model.model, checker: checker?.model ?? null, turns, checkShare, maxCheckShare: set.maxCheckShare, skipped, pass }
}

function result(said: string, route: string | null, ms: number, used: { job: number; check: number }, note: string, problems: string[]): DemoTurnResult {
  return { said, route, ms: Math.round(ms), jobUsd: used.job, checkUsd: used.check, costUsd: used.job + used.check, note, problems, pass: problems.length === 0 }
}

const doneBatch = (events: readonly AiStreamEvent[]) => {
  const done = events.find((e) => e.type === 'done')
  return done?.type === 'done' ? done.batch : null
}

function check(turn: Turn, route: string | null, events: readonly AiStreamEvent[]): string[] {
  const problems = events.flatMap((e) => (e.type === 'error' ? [`error ${e.code}: ${e.message}`] : []))
  const want = turn.expect
  if (want.route && route !== want.route) problems.push(`routed to ${route ?? 'nothing'}, expected ${want.route}`)
  if (want.sourced) {
    const nodes = (doneBatch(events)?.ops ?? []).flatMap((op) => (op.op === 'add_node' ? [op] : []))
    const bare = nodes.filter((n) => !n.data?.sources?.length && n.data?.origin?.grounded !== false)
    if (!nodes.length) problems.push('no nodes proposed')
    else if (bare.length) problems.push(`${bare.length} of ${nodes.length} nodes have no source and aren't marked general knowledge`)
  }
  if (want.factCheck && !events.some((e) => e.type === 'fact_check')) problems.push('no fact-check')
  if (want.fileSources && !events.some((e) => e.type === 'sources' && e.sources.some((s) => s.kind === 'file'))) problems.push('the answer cites no page of the file')
  if (want.choices && !events.some((e) => e.type === 'choices')) problems.push('no choices offered')
  if (want.action && !events.some((e) => e.type === 'action' && e.action.kind === want.action)) problems.push(`no ${want.action} action`)
  return problems
}

/** A few words on what the chat would show. */
function noteOf(events: readonly AiStreamEvent[]): string {
  const parts: string[] = []
  const nodes = (doneBatch(events)?.ops ?? []).filter((op) => op.op === 'add_node').length
  if (nodes) parts.push(`${nodes} nodes`)
  const verdicts = events.flatMap((e) => (e.type === 'fact_check' ? e.checks.map((c) => c.verdict) : []))
  if (verdicts.length) {
    const counts = new Map<string, number>()
    for (const v of verdicts) counts.set(v, (counts.get(v) ?? 0) + 1)
    parts.push(`checked: ${[...counts].map(([v, n]) => `${n} ${v}`).join(', ')}`)
  }
  const sources = events.find((e) => e.type === 'sources')
  if (sources?.type === 'sources') {
    const pages = sources.sources.flatMap((s) => (s.kind === 'file' && s.page ? [s.page] : []))
    parts.push(sources.sources.length ? `chips: ${sources.sources.length}${pages.length ? `, pages ${[...new Set(pages)].join(' ')}` : ''}` : 'general knowledge')
  }
  const offered = events.find((e) => e.type === 'choices')
  if (offered?.type === 'choices') parts.push(`${offered.options.length} choices`)
  for (const e of events) if (e.type === 'action' && e.action.kind === 'set_mastery') parts.push(`marked ${e.action.status}`)
  return parts.join('; ')
}

/** The adapter, adding the cost of each call to `add`, also for a call that fails. Keeps it streaming when it streams. */
function meter(inner: ModelAdapter, add: (usd: number) => void): ModelAdapter {
  return {
    provider: inner.provider,
    model: inner.model,
    ...(inner.vision ? { vision: true } : {}),
    async generate<T>(request: StructuredRequest<T>): Promise<ModelResult<T>> {
      try {
        const out = await inner.generate(request)
        add(out.usage.costUsd ?? 0)
        return out
      } catch (err) {
        add(usageOfError(err)?.costUsd ?? 0)
        throw err
      }
    },
    ...(inner.streamJson
      ? {
          async *streamJson(request: StructuredRequest<unknown>): AsyncGenerator<string, StreamEnd, void> {
            try {
              const end = yield* inner.streamJson!(request)
              add(end.usage.costUsd ?? 0)
              return end
            } catch (err) {
              add(usageOfError(err)?.costUsd ?? 0)
              throw err
            }
          },
        }
      : {}),
  }
}

const usd = (n: number) => `$${n.toFixed(4)}`

export function formatDemoResult(result: DemoSetResult): string {
  const rows = result.turns.map((t, i) => [String(i + 1), t.pass ? 'pass' : 'FAIL', t.route ?? '-', usd(t.costUsd), usd(t.checkUsd), `${t.ms}`, `"${t.said.length > 40 ? `${t.said.slice(0, 39)}…` : t.said}"`, t.note])
  const header = ['turn', 'result', 'route', 'cost', 'check', 'ms', 'message', 'shown']
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()
  const total = result.turns.reduce((sum, t) => sum + t.costUsd, 0)
  const share =
    result.checkShare === null
      ? 'Fact-check share of the map cost: not measured (no priced, fact-checked map).'
      : `Fact-check adds ${(result.checkShare * 100).toFixed(1)}% to the map's own cost, limit ${(result.maxCheckShare * 100).toFixed(0)}%: ${result.checkShare <= result.maxCheckShare ? 'pass' : 'FAIL'}`
  const problems = result.turns.flatMap((t, i) => t.problems.map((p) => `  turn ${i + 1}: ${p}`))
  return [
    `Demo set: ${result.set} (${result.model}${result.checker ? `, fact-check on ${result.checker}` : ', no fact-check model'})`,
    '',
    line(header),
    ...rows.map(line),
    '',
    share,
    ...(result.skipped ? [`Skipped ${result.skipped} turns after the run was stopped.`] : []),
    ...(problems.length ? ['', 'Problems:', ...problems] : []),
    `Total: ${result.pass ? 'pass' : 'FAIL'}, ${usd(total)}`,
  ].join('\n')
}
