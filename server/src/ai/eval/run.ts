import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { AiStreamEvent } from '../../../../src/shared/ai'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { toHttpError } from '../../errors'
import { AiJobRequestSchema, describeIssues } from '../jobSchema'
import { MemoryAiPorts } from '../memoryPorts'
import type { ModelAdapter } from '../model'
import { prepareJob, streamJob } from '../runJob'
import { EvalSetSchema, type EvalSet } from './evalSet'
import { scoreCase, type Score } from './scorers'

export interface CaseResult {
  id: string
  pass: boolean
  scores: Score[]
  tokensIn: number
  tokensOut: number
  costUsd: number
  ms: number
  /** Time to the first ops event, which C1.5 wants under 10 s for a file; null when no ops came. */
  firstMs: number | null
}

export interface SetResult {
  set: string
  model: string
  cases: CaseResult[]
  /** Cases left out because the run was told to stop, e.g. at its cost cap. */
  skipped: number
}

export interface RunOptions {
  /** Checked before each case; true leaves the rest out. */
  stop?: () => boolean
}

const BOARD_ID = 'eval-board'
const EVAL_USER = { id: 'eval-user' }
const BOARDS: Record<'empty' | 'sample', BoardSnapshot> = { empty: { clusters: [], nodes: [], edges: [] }, sample: sampleBoard }
/** The id a case's `file` is uploaded under. */
export const EVAL_FILE_ID = 'eval-file'

export function loadEvalSet(file: string): EvalSet {
  const parsed = EvalSetSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  if (!parsed.success) throw new Error(`${file} is not a valid eval set: ${describeIssues(parsed.error)}`)
  const dir = path.dirname(file)
  return { ...parsed.data, cases: parsed.data.cases.map((c) => (c.file ? { ...c, file: path.resolve(dir, c.file) } : c)) }
}

/** One map per file in `dir` (C1.10). No node range, so the table only reports counts. */
export function filesSet(dir: string): EvalSet {
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort()
  if (!names.length) throw new Error(`${dir} has no files to run`)
  return {
    name: `files in ${path.basename(dir)}`,
    cases: names.map((name) => ({
      id: name,
      board: 'empty',
      file: path.join(dir, name),
      request: { kind: 'generate_map', input: { kind: 'file', fileId: EVAL_FILE_ID } },
      expect: { maxDuplicateRate: 0 },
    })),
  }
}

/** Runs every case through the AI module, one at a time, each on a fresh board. */
export async function runEvalSet(set: EvalSet, model: ModelAdapter, options: RunOptions = {}): Promise<SetResult> {
  const cases: CaseResult[] = []
  for (const c of set.cases) {
    if (options.stop?.()) break
    const board = BOARDS[c.board]
    const ports = new MemoryAiPorts()
    ports.addBoard(BOARD_ID, { snapshot: board, members: { [EVAL_USER.id]: 'owner' } })
    const started = performance.now()
    const events: AiStreamEvent[] = []
    let firstMs: number | null = null
    let failure: string | null = null

    const request = AiJobRequestSchema.safeParse({ ...c.request, boardId: BOARD_ID, baseVersion: 0 })
    if (!request.success) failure = `invalid request: ${describeIssues(request.error)}`
    else {
      try {
        // A generic type, so the extension picks the reader, and a plain Uint8Array: pdf.js refuses a Node Buffer.
        if (c.file) ports.addFile({ id: EVAL_FILE_ID, name: path.basename(c.file), mimeType: 'application/octet-stream', bytes: new Uint8Array(readFileSync(c.file)), readers: [EVAL_USER.id] })
        const job = await prepareJob(EVAL_USER, request.data, ports)
        for await (const e of streamJob(job, undefined, { ports, model, logError: () => {} })) {
          if (e.type === 'ops' && firstMs === null) firstMs = Math.round(performance.now() - started)
          events.push(e)
        }
      } catch (err) {
        const known = toHttpError(err)
        failure = known ? `${known.code}: ${known.message}` : String(err)
      }
    }

    const scores: Score[] = failure ? [{ name: 'valid', value: 0, pass: false, hard: true, detail: failure }] : scoreCase(board, events, c.expect)
    const usage = events.find((e) => e.type === 'usage')
    cases.push({
      id: c.id,
      pass: scores.every((s) => s.pass || !s.hard),
      scores,
      tokensIn: usage?.type === 'usage' ? usage.tokensIn : 0,
      tokensOut: usage?.type === 'usage' ? usage.tokensOut : 0,
      costUsd: usage?.type === 'usage' ? (usage.costUsd ?? 0) : 0,
      ms: Math.round(performance.now() - started),
      firstMs,
    })
  }
  return { set: set.name, model: model.model, cases, skipped: set.cases.length - cases.length }
}

/** Median and slowest time to the first ops, over the cases that sent any. */
export function firstOpsTimes(cases: CaseResult[]): { median: number; slowest: number } | null {
  const times = cases.flatMap((c) => (c.firstMs === null ? [] : [c.firstMs])).sort((a, b) => a - b)
  if (!times.length) return null
  const mid = Math.floor(times.length / 2)
  return { median: times.length % 2 ? times[mid] : Math.round((times[mid - 1] + times[mid]) / 2), slowest: times[times.length - 1] }
}

/** One model's results over a whole run, for the comparison. */
export interface ModelTally {
  model: string
  passed: number
  ran: number
  costUsd: number
  /** Job cases only, for time to the first ops. Friend cases are conversations, timed differently. */
  jobCases: CaseResult[]
}

/** One row per model, printed when a run compares several. */
export function formatComparison(tallies: ModelTally[]): string {
  const rows = tallies.map((t) => {
    const first = firstOpsTimes(t.jobCases)
    return [t.model, `${t.passed}/${t.ran}`, `$${t.costUsd.toFixed(4)}`, first ? String(first.median) : '-', first ? String(first.slowest) : '-']
  })
  const header = ['model', 'passed', 'cost', 'first ops median ms', 'slowest ms']
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()
  return ['Models compared', '', line(header), ...rows.map(line)].join('\n')
}

/** A plain-text table: one row per case, a total, then why each failed case failed. */
export function formatResult(result: SetResult): string {
  const value = (c: CaseResult, name: Score['name']) => c.scores.find((s) => s.name === name)
  const rows = result.cases.map((c) => {
    const dup = value(c, 'duplicates')
    return [
      c.id,
      c.pass ? 'pass' : 'FAIL',
      String(value(c, 'nodes')?.value ?? '-'),
      dup ? `${Math.round(dup.value * 100)}%` : '-',
      String(value(c, 'dangling_edges')?.value ?? '-'),
      String(c.tokensIn + c.tokensOut),
      `$${c.costUsd.toFixed(4)}`,
      c.firstMs === null ? '-' : String(c.firstMs),
      String(c.ms),
    ]
  })
  const header = ['case', 'result', 'nodes', 'dup', 'dangling', 'tokens', 'cost', 'first ms', 'ms']
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()

  const passed = result.cases.filter((c) => c.pass).length
  const tokens = result.cases.reduce((sum, c) => sum + c.tokensIn + c.tokensOut, 0)
  const cost = result.cases.reduce((sum, c) => sum + c.costUsd, 0)
  const first = firstOpsTimes(result.cases)
  const total = [
    `Total: ${passed}/${result.cases.length} passed`,
    ...(result.skipped ? [`${result.skipped} not run`] : []),
    `${tokens} tokens`,
    `$${cost.toFixed(4)}`,
    ...(first ? [`first ops median ${first.median} ms, slowest ${first.slowest} ms`] : []),
  ]
  const out = [`Eval set: ${result.set} (model ${result.model})`, '', line(header), ...rows.map(line), '', total.join(', ')]

  const failures = result.cases.flatMap((c) => c.scores.filter((s) => s.hard && !s.pass).map((s) => `  ${c.id}: ${s.name}${s.detail ? `: ${s.detail}` : ''}`))
  if (failures.length) out.push('', 'Failed checks:', ...failures)
  return out.join('\n')
}
