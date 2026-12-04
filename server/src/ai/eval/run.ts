import { readFileSync } from 'node:fs'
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
}

const BOARD_ID = 'eval-board'
const EVAL_USER = { id: 'eval-user' }
const BOARDS: Record<'empty' | 'sample', BoardSnapshot> = { empty: { clusters: [], nodes: [], edges: [] }, sample: sampleBoard }

export function loadEvalSet(file: string): EvalSet {
  const parsed = EvalSetSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  if (!parsed.success) throw new Error(`${file} is not a valid eval set: ${describeIssues(parsed.error)}`)
  return parsed.data
}

/** Runs every case through the AI module, one at a time, each on a fresh board. */
export async function runEvalSet(set: EvalSet, model: ModelAdapter): Promise<SetResult> {
  const cases: CaseResult[] = []
  for (const c of set.cases) {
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
  return { set: set.name, model: model.model, cases }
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
      c.firstMs === null ? '-' : String(c.firstMs),
      String(c.ms),
    ]
  })
  const header = ['case', 'result', 'nodes', 'dup', 'dangling', 'tokens', 'first ms', 'ms']
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()

  const passed = result.cases.filter((c) => c.pass).length
  const tokens = result.cases.reduce((sum, c) => sum + c.tokensIn + c.tokensOut, 0)
  const cost = result.cases.reduce((sum, c) => sum + c.costUsd, 0)
  const out = [`Eval set: ${result.set} (model ${result.model})`, '', line(header), ...rows.map(line), '', `Total: ${passed}/${result.cases.length} passed, ${tokens} tokens, $${cost.toFixed(4)}`]

  const failures = result.cases.flatMap((c) => c.scores.filter((s) => s.hard && !s.pass).map((s) => `  ${c.id}: ${s.name}${s.detail ? `: ${s.detail}` : ''}`))
  if (failures.length) out.push('', 'Failed checks:', ...failures)
  return out.join('\n')
}
