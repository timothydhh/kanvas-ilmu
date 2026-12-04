import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { AiJobKind } from '../../../../src/shared/ai'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { routeMessage } from '../assistant/route'
import { describeIssues } from '../jobSchema'
import { FIND_BOARDS } from './findSet'

/**
 * Assistant routing eval (U11): chat window messages on fixed boards, scored on whether the assistant
 * picks the right job. Routing is rules only, so it runs without a model.
 */

const BOARDS: Record<'empty' | keyof typeof FIND_BOARDS, BoardSnapshot> = { empty: { clusters: [], nodes: [], edges: [] }, ...FIND_BOARDS }
const KINDS = ['generate_map', 'expand_node', 'import_markdown', 'chat', 'explain_term'] as const satisfies readonly AiJobKind[]

export const RouteCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/, 'use lowercase letters, digits and dashes'),
  note: z.string().optional(),
  board: z.enum(['empty', 'sample', 'demo', 'fisika']),
  message: z.string().min(1),
  /** Ids of the nodes selected when the message was sent. */
  selected: z.array(z.string().min(1)).optional(),
  /** How many files were attached. */
  files: z.number().int().min(0).max(20).optional(),
  expect: z.enum(KINDS),
  /** The node an `expand_node` or `explain_term` job should be about. */
  node: z.string().min(1).optional(),
})

export const RouteSetSchema = z.strictObject({
  name: z.string().min(1),
  /** Tells `npm run eval` this is a routing set, not a job set. */
  kind: z.literal('route'),
  description: z.string().optional(),
  /** Lowest share of messages routed right that passes, 0 to 1. */
  target: z.number().min(0).max(1).default(0.9),
  cases: z.array(RouteCaseSchema).min(1),
})

export type RouteCase = z.infer<typeof RouteCaseSchema>
export type RouteSet = z.infer<typeof RouteSetSchema>

export interface RouteCaseResult {
  id: string
  message: string
  expected: string
  got: string
  rule: string
  pass: boolean
}

export interface RouteSetResult {
  set: string
  target: number
  cases: RouteCaseResult[]
  accuracy: number
  pass: boolean
}

/** True when the file is a routing set (`"kind": "route"`), so the CLI knows which runner to use. */
export function isRouteSetFile(file: string): boolean {
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return typeof data === 'object' && data !== null && (data as { kind?: unknown }).kind === 'route'
  } catch {
    return false // let the job-set loader report the bad file
  }
}

export function loadRouteSet(file: string): RouteSet {
  const parsed = RouteSetSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  if (!parsed.success) throw new Error(`${file} is not a valid routing set: ${describeIssues(parsed.error)}`)
  return parsed.data
}

export function runRouteCase(c: RouteCase): RouteCaseResult {
  const snapshot = BOARDS[c.board]
  const fileIds = Array.from({ length: c.files ?? 0 }, (_, i) => `file-${i + 1}`)
  const { request, rule } = routeMessage(
    { boardId: 'eval-board', baseVersion: 0, message: c.message, ...(fileIds.length ? { fileIds } : {}), ...(c.selected ? { selection: { nodeIds: c.selected, clusterIds: [] } } : {}) },
    snapshot,
    null,
  )
  const on = request.kind === 'expand_node' || request.kind === 'explain_term' ? request.nodeId : undefined
  const got = on ? `${request.kind} ${on}` : request.kind
  const expected = c.node ? `${c.expect} ${c.node}` : c.expect
  const pass = request.kind === c.expect && (c.node === undefined || on === c.node)
  return { id: c.id, message: c.message, expected, got, rule, pass }
}

export function runRouteSet(set: RouteSet): RouteSetResult {
  const cases = set.cases.map(runRouteCase)
  const accuracy = cases.filter((c) => c.pass).length / cases.length
  return { set: set.name, target: set.target, cases, accuracy, pass: accuracy >= set.target }
}

const oneLine = (s: string, max = 40) => {
  const flat = s.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** A plain-text table, the accuracy, and the misses. */
export function formatRouteResult(result: RouteSetResult): string {
  const rows = result.cases.map((c) => [c.id, c.pass ? 'pass' : 'MISS', oneLine(c.message), c.expected, c.got, c.rule])
  const header = ['case', 'result', 'message', 'expected', 'got', 'rule']
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()
  const right = result.cases.filter((c) => c.pass).length
  return [
    `Routing set: ${result.set}`,
    '',
    line(header),
    ...rows.map(line),
    '',
    `Routed right: ${right}/${result.cases.length} (${(result.accuracy * 100).toFixed(1)}%), target ${(result.target * 100).toFixed(0)}%: ${result.pass ? 'pass' : 'FAIL'}`,
  ].join('\n')
}
