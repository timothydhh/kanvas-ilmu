import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { AiStreamEvent } from '../../../../src/shared/ai'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import { checkBatch } from '../../../../src/shared/ops'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { toHttpError } from '../../errors'
import { describeIssues } from '../jobSchema'
import { MemoryAiPorts } from '../memoryPorts'
import type { ModelAdapter } from '../model'
import { prepareJob, streamJob } from '../runJob'
import type { RunOptions } from './run'

/**
 * Goal-to-map eval (C1.11, Study Friend FG1 and §11): a simulated student sends a goal sentence and answers
 * Friend's questions. A case passes when a starter map that passes `checkBatch` arrives within `maxTurns`
 * chat turns. On the fake model this checks the engine, memory and pipeline, not the quality of the questions.
 */

const BOARD_ID = 'eval-board'
const EVAL_USER = { id: 'eval-user' }
const BOARDS: Record<'empty' | 'sample', BoardSnapshot> = { empty: { clusters: [], nodes: [], edges: [] }, sample: sampleBoard }

/** What the student says when Friend neither asks nor builds. */
const NUDGE = { en: 'Just show me a starter map.', id: 'Langsung buatkan peta awalnya saja.' }

export const FriendCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/, 'use lowercase letters, digits and dashes'),
  note: z.string().optional(),
  lang: z.enum(['en', 'id']),
  board: z.enum(['empty', 'sample']).default('empty'),
  goal: z.string().min(1),
  /** What the student answers to each question, in order. Past the end they tap the first chip. */
  answers: z.array(z.string().min(1)).optional(),
})

export const FriendSetSchema = z.strictObject({
  name: z.string().min(1),
  /** Tells `npm run eval` this is a Friend set. */
  kind: z.literal('friend'),
  description: z.string().optional(),
  maxTurns: z.number().int().min(1).max(10).default(3),
  cases: z.array(FriendCaseSchema).min(1),
})

export type FriendCase = z.infer<typeof FriendCaseSchema>
export type FriendSet = z.infer<typeof FriendSetSchema>

export interface FriendCaseResult {
  id: string
  pass: boolean
  /** Turns until the map arrived, or until the case stopped. */
  turns: number
  questions: number
  nodes: number
  tokens: number
  costUsd: number
  ms: number
  detail?: string
}

export interface FriendSetResult {
  set: string
  model: string
  maxTurns: number
  cases: FriendCaseResult[]
  /** Cases left out because the run was told to stop, e.g. at its cost cap. */
  skipped: number
}

export function isFriendSetFile(file: string): boolean {
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return typeof data === 'object' && data !== null && (data as { kind?: unknown }).kind === 'friend'
  } catch {
    return false // let the job-set loader report the bad file
  }
}

export function loadFriendSet(file: string): FriendSet {
  const parsed = FriendSetSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  if (!parsed.success) throw new Error(`${file} is not a valid Friend set: ${describeIssues(parsed.error)}`)
  return parsed.data
}

/** One conversation on a fresh board, through the same prepareJob and streamJob as the route. */
export async function runFriendCase(c: FriendCase, model: ModelAdapter, maxTurns: number): Promise<FriendCaseResult> {
  const board = BOARDS[c.board]
  const ports = new MemoryAiPorts()
  ports.addBoard(BOARD_ID, { snapshot: board, members: { [EVAL_USER.id]: 'owner' } })
  const started = performance.now()
  let conversationId: string | null = null
  let message = c.goal
  let questions = 0
  let tokens = 0
  let costUsd = 0
  const end = (turns: number, pass: boolean, extra: { nodes?: number; detail?: string } = {}): FriendCaseResult => ({
    id: c.id,
    pass,
    turns,
    questions,
    nodes: extra.nodes ?? 0,
    tokens,
    costUsd,
    ms: Math.round(performance.now() - started),
    ...(extra.detail ? { detail: extra.detail } : {}),
  })

  for (let turn = 1; turn <= maxTurns; turn++) {
    const events: AiStreamEvent[] = []
    try {
      const job = await prepareJob(EVAL_USER, { kind: 'chat', boardId: BOARD_ID, baseVersion: 0, conversationId, message }, ports)
      for await (const e of streamJob(job, undefined, { ports, model, logError: () => {} })) events.push(e)
    } catch (err) {
      const known = toHttpError(err)
      return end(turn, false, { detail: `turn ${turn}: ${known ? `${known.code}: ${known.message}` : String(err)}` })
    }
    for (const e of events) {
      if (e.type === 'job' && e.conversationId) conversationId = e.conversationId
      if (e.type === 'usage') {
        tokens += e.tokensIn + e.tokensOut
        costUsd += e.costUsd ?? 0
      }
    }

    const last = events[events.length - 1]
    if (last?.type === 'error') return end(turn, false, { detail: `turn ${turn}: ${last.code}: ${last.message}` })
    if (last?.type !== 'done') return end(turn, false, { detail: `turn ${turn}: no terminal event` })
    if (last.batch) {
      const checked = checkBatch(board, last.batch)
      const nodes = last.batch.ops.filter((o) => o.op === 'add_node').length
      if (!checked.ok) return end(turn, false, { nodes, detail: `turn ${turn}: the map fails checkBatch: ${checked.errors[0]?.message}` })
      return end(turn, true, { nodes })
    }

    const chips = events.find((e) => e.type === 'choices')
    if (chips?.type === 'choices') {
      questions++
      message = c.answers?.[questions - 1] ?? chips.options[0]?.label ?? NUDGE[c.lang]
    } else message = NUDGE[c.lang]
  }
  return end(maxTurns, false, { detail: `no starter map after ${maxTurns} turns` })
}

export async function runFriendSet(set: FriendSet, model: ModelAdapter, options: RunOptions = {}): Promise<FriendSetResult> {
  const cases: FriendCaseResult[] = []
  for (const c of set.cases) {
    if (options.stop?.()) break
    cases.push(await runFriendCase(c, model, set.maxTurns))
  }
  return { set: set.name, model: model.model, maxTurns: set.maxTurns, cases, skipped: set.cases.length - cases.length }
}

/** Median turns to a map over all cases; a case without a map counts as never. */
export function medianTurns(result: FriendSetResult): number {
  const turns = result.cases.map((c) => (c.pass ? c.turns : Infinity)).sort((a, b) => a - b)
  const mid = Math.floor(turns.length / 2)
  return turns.length % 2 ? turns[mid] : (turns[mid - 1] + turns[mid]) / 2
}

/** A plain-text table, the pass count and median turns, then why each failed case failed. */
export function formatFriendResult(result: FriendSetResult): string {
  const rows = result.cases.map((c) => [c.id, c.pass ? 'pass' : 'FAIL', String(c.turns), String(c.questions), String(c.nodes), String(c.tokens), String(c.ms)])
  const header = ['case', 'result', 'turns', 'questions', 'nodes', 'tokens', 'ms']
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()

  const passed = result.cases.filter((c) => c.pass).length
  const median = medianTurns(result)
  const tokens = result.cases.reduce((sum, c) => sum + c.tokens, 0)
  const cost = result.cases.reduce((sum, c) => sum + c.costUsd, 0)
  const out = [
    `Friend set: ${result.set} (model ${result.model})`,
    '',
    line(header),
    ...rows.map(line),
    '',
    `Total: ${passed}/${result.cases.length} reached a valid starter map within ${result.maxTurns} turns${result.skipped ? ` (${result.skipped} not run)` : ''}; median ${Number.isFinite(median) ? median : `over ${result.maxTurns}`} turns, ${tokens} tokens, $${cost.toFixed(4)}`,
  ]
  const failures = result.cases.filter((c) => !c.pass)
  if (failures.length) out.push('', 'Failed cases:', ...failures.map((c) => `  ${c.id}: ${c.detail ?? 'failed'}`))
  return out.join('\n')
}
