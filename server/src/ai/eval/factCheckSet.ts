import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { FactCheckVerdict } from '../../../../src/shared/ai'
import type { Op } from '../../../../src/shared/ops'
import { factCheck } from '../check/factCheck'
import { describeIssues } from '../jobSchema'
import type { ModelAdapter } from '../model'

/**
 * Fact-check sets (U14): pages of course material and statements about them, some planted wrong. The checker
 * model labels them; a set passes when every planted statement is flagged and no backed one is. Run with the
 * cheap model the server uses: `npm run eval -- ../evals/factcheck/planted.json --model anthropic:claude-haiku-5-5`.
 */
const StatementSchema = z.strictObject({
  title: z.string().min(1),
  takeaway: z.string().min(1).optional(),
  pages: z.array(z.number().int().min(1)).min(1),
  /** unsupported: planted wrong, must be flagged. supported: backed, must not be flagged. partly: either flag is right. */
  expect: z.enum(['supported', 'partly', 'unsupported']),
})

export const FactCheckSetSchema = z.strictObject({
  name: z.string().min(1),
  kind: z.literal('factcheck'),
  description: z.string().optional(),
  cases: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        note: z.string().optional(),
        pages: z.array(z.strictObject({ page: z.number().int().min(1), text: z.string().min(1) })).min(1),
        statements: z.array(StatementSchema).min(1),
      }),
    )
    .min(1),
})
export type FactCheckSet = z.infer<typeof FactCheckSetSchema>

export function isFactCheckSetFile(file: string): boolean {
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return typeof data === 'object' && data !== null && (data as { kind?: unknown }).kind === 'factcheck'
  } catch {
    return false
  }
}

export function loadFactCheckSet(file: string): FactCheckSet {
  const parsed = FactCheckSetSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  if (!parsed.success) throw new Error(`${file} is not a valid fact-check set: ${describeIssues(parsed.error)}`)
  return parsed.data
}

export interface FactCheckStatementResult {
  title: string
  expect: FactCheckVerdict
  /** null: the checker gave no verdict. */
  got: FactCheckVerdict | null
  right: boolean
}

export interface FactCheckCaseResult {
  id: string
  statements: FactCheckStatementResult[]
  pass: boolean
  costUsd: number
  error?: string
}

export interface FactCheckSetResult {
  set: string
  model: string
  cases: FactCheckCaseResult[]
  /** Planted statements flagged unsupported, of all planted. */
  caught: { flagged: number; planted: number }
  /** Backed statements flagged unsupported. */
  falseAlarms: number
  pass: boolean
}

/** A flag (unsupported) is right for a planted statement and wrong for a backed one; "partly" is a soft call either way. */
export function isRight(expect: FactCheckVerdict, got: FactCheckVerdict | null): boolean {
  if (expect === 'unsupported') return got === 'unsupported'
  if (expect === 'supported') return got === 'supported' || got === 'partly'
  return got !== null
}

export async function runFactCheckSet(set: FactCheckSet, model: ModelAdapter, options: { stop?: () => boolean } = {}): Promise<FactCheckSetResult> {
  const cases: FactCheckCaseResult[] = []
  for (const c of set.cases) {
    if (options.stop?.()) break
    // Each statement as a node of a map from one file, citing its pages, as the pipeline makes them.
    const ops: Op[] = c.statements.map((s, i) => ({
      op: 'add_node',
      id: `n${i + 1}`,
      clusterId: null,
      kind: 'concept',
      title: s.title,
      x: 0,
      y: i * 100,
      data: { ...(s.takeaway ? { takeaway: s.takeaway } : {}), sources: s.pages.map((page) => ({ fileId: 'eval-file', page, kind: 'file' as const })), origin: { by: 'ai' as const, grounded: true } },
    }))
    let costUsd = 0
    try {
      const checks = await factCheck({ checker: model, ops, fileId: 'eval-file', pages: c.pages, charge: (u) => (costUsd += u.costUsd ?? 0) })
      const verdict = new Map(checks.map((k) => ['nodeId' in k.target ? k.target.nodeId : '', k.verdict]))
      const statements = c.statements.map((s, i) => {
        const got = verdict.get(`n${i + 1}`) ?? null
        return { title: s.title, expect: s.expect, got, right: isRight(s.expect, got) }
      })
      cases.push({ id: c.id, statements, pass: statements.every((s) => s.right), costUsd })
    } catch (err) {
      const statements = c.statements.map((s) => ({ title: s.title, expect: s.expect, got: null, right: false }))
      cases.push({ id: c.id, statements, pass: false, costUsd, error: err instanceof Error ? err.message : String(err) })
    }
  }
  const all = cases.flatMap((c) => c.statements)
  const planted = all.filter((s) => s.expect === 'unsupported')
  const caught = { flagged: planted.filter((s) => s.got === 'unsupported').length, planted: planted.length }
  const falseAlarms = all.filter((s) => s.expect === 'supported' && s.got === 'unsupported').length
  return { set: set.name, model: model.model, cases, caught, falseAlarms, pass: cases.length === set.cases.length && cases.every((c) => c.pass) }
}

export function formatFactCheckResult(r: FactCheckSetResult): string {
  const rows = r.cases.flatMap((c) => c.statements.map((s) => [c.id, s.right ? 'pass' : 'MISS', s.expect, s.got ?? (c.error ? 'error' : 'none'), s.title.slice(0, 50)]))
  const header = ['case', 'result', 'expected', 'got', 'statement']
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)))
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()
  const cost = r.cases.reduce((sum, c) => sum + c.costUsd, 0)
  const errors = r.cases.filter((c) => c.error)
  return [
    `Fact-check set: ${r.set} (${r.model})`,
    '',
    line(header),
    ...rows.map(line),
    '',
    `Planted statements flagged: ${r.caught.flagged}/${r.caught.planted}. False alarms on backed statements: ${r.falseAlarms}. Cost $${cost.toFixed(4)}. ${r.pass ? 'pass' : 'FAIL'}`,
    ...(errors.length ? ['', 'Errors:', ...errors.map((c) => `  ${c.id}: ${c.error}`)] : []),
  ].join('\n')
}
