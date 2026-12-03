import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { demoBoard } from '../../../../src/shared/fixtures/demoBoard'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { findAndPoint, type FindResult } from '../friend/actions'
import { searchBoard } from '../friend/search'
import { describeIssues } from '../jobSchema'
import { fisikaBoard } from './fisikaBoard'

/**
 * Find-query eval (C1.12, Study Friend §11): queries against fixed boards, scored on
 * whether find-and-point lands on the right node or box first (top-1) and whether the
 * right one is among the first three, the chips (top-3). Runs without a model.
 */

export const FIND_BOARDS: Record<'sample' | 'demo' | 'fisika', BoardSnapshot> = { sample: sampleBoard, demo: demoBoard, fisika: fisikaBoard }

const id = z.string().min(1)

export const FindCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/, 'use lowercase letters, digits and dashes'),
  note: z.string().optional(),
  board: z.enum(['sample', 'demo', 'fisika']),
  query: z.string().min(1),
  /** The node or box the query should land on; `null` when it should find nothing. Leave out for path cases. */
  expect: z.union([z.strictObject({ node: id }), z.strictObject({ cluster: id }), z.null()]).optional(),
  /** For "from X to Y" requests: the highlighted nodes, in order. */
  path: z.array(id).min(2).optional(),
}).refine((c) => (c.expect === undefined) !== (c.path === undefined), 'give exactly one of expect and path')

export const FindSetSchema = z.strictObject({
  name: z.string().min(1),
  /** Tells `npm run eval` this is a find set, not a job set. */
  kind: z.literal('find'),
  description: z.string().optional(),
  /** Lowest top-1 accuracy that passes, 0 to 1. */
  target: z.number().min(0).max(1).default(0.9),
  cases: z.array(FindCaseSchema).min(1),
})

export type FindCase = z.infer<typeof FindCaseSchema>
export type FindSet = z.infer<typeof FindSetSchema>

export interface FindCaseResult {
  id: string
  query: string
  expected: string
  got: string
  top1: boolean
  top3: boolean
}

export interface FindSetResult {
  set: string
  target: number
  cases: FindCaseResult[]
  top1: number
  top3: number
  pass: boolean
}

/** True when the file is a find set (`"kind": "find"`), so the CLI knows which runner to use. */
export function isFindSetFile(file: string): boolean {
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return typeof data === 'object' && data !== null && (data as { kind?: unknown }).kind === 'find'
  } catch {
    return false // let the job-set loader report the bad file
  }
}

export function loadFindSet(file: string): FindSet {
  const parsed = FindSetSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  if (!parsed.success) throw new Error(`${file} is not a valid find set: ${describeIssues(parsed.error)}`)
  return parsed.data
}

const label = (target: { node: string } | { cluster: string } | null | undefined) =>
  !target ? 'nothing' : 'node' in target ? `node ${target.node}` : `box ${target.cluster}`

function summarize(result: FindResult): string {
  switch (result.status) {
    case 'found':
      return `${result.match.kind === 'cluster' ? 'box' : 'node'} ${result.match.id}`
    case 'several':
      return `several ${result.action.nodeIds.join(',')}`
    case 'path':
      return `path ${result.action.nodeIds.join('>')}${result.action.ordered ? '' : ' (unordered)'}`
    case 'not_found':
      return 'nothing'
  }
}

export function runFindCase(c: FindCase): FindCaseResult {
  const board = FIND_BOARDS[c.board]
  const result = findAndPoint(board, c.query)
  const got = summarize(result)

  if (c.path) {
    const ok = result.status === 'path' && result.action.ordered === true && result.action.nodeIds.join('>') === c.path.join('>')
    return { id: c.id, query: c.query, expected: `path ${c.path.join('>')}`, got, top1: ok, top3: ok }
  }

  const expected = c.expect ?? null
  if (expected === null) {
    const ok = result.status === 'not_found'
    return { id: c.id, query: c.query, expected: 'nothing', got, top1: ok, top3: ok }
  }

  const kind = 'node' in expected ? 'node' : 'cluster'
  const want = 'node' in expected ? expected.node : expected.cluster
  const ranked = searchBoard(board, c.query, { limit: 3 })
  const isWanted = (m: { kind: string; id: string } | undefined) => m?.kind === kind && m.id === want
  const top1 = result.status !== 'not_found' && result.status !== 'path' && isWanted(ranked[0])
  const top3 = result.status !== 'not_found' && ranked.some(isWanted)
  return { id: c.id, query: c.query, expected: label(expected), got, top1, top3 }
}

export function runFindSet(set: FindSet): FindSetResult {
  const cases = set.cases.map(runFindCase)
  const share = (key: 'top1' | 'top3') => cases.filter((c) => c[key]).length / cases.length
  const top1 = share('top1')
  return { set: set.name, target: set.target, cases, top1, top3: share('top3'), pass: top1 >= set.target }
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`

/** A plain-text table, the two accuracies, and the misses. */
export function formatFindResult(result: FindSetResult): string {
  const rows = result.cases.map((c) => [c.id, c.top1 ? 'pass' : 'MISS', c.top3 ? 'yes' : 'no', c.expected, c.got])
  const header = ['case', 'top-1', 'top-3', 'expected', 'got']
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()
  const hits = result.cases.filter((c) => c.top1).length
  const out = [
    `Find set: ${result.set}`,
    '',
    line(header),
    ...rows.map(line),
    '',
    `Top-1: ${hits}/${result.cases.length} (${pct(result.top1)}), target ${pct(result.target)}: ${result.pass ? 'pass' : 'FAIL'}`,
    `Top-3: ${pct(result.top3)}`,
  ]
  const misses = result.cases.filter((c) => !c.top1)
  if (misses.length) out.push('', 'Misses:', ...misses.map((c) => `  ${c.id}: "${c.query}" expected ${c.expected}, got ${c.got}`))
  return out.join('\n')
}
