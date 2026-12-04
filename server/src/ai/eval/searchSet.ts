import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { SearchHit } from '../../../../src/shared/ai'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { describeIssues } from '../jobSchema'
import { search } from '../search/search'
import { FIND_BOARDS } from './findSet'

/**
 * Search eval (U13): messy queries against fixed boards and the pages their nodes cite, scored on whether the right
 * node or page comes first (top-1) or among the first three (top-3), and on whether the web is asked only when the
 * course material doesn't cover the query. Runs without a model or the network: the web is a stand-in.
 */

const id = z.string().min(1)

const SearchCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/, 'use lowercase letters, digits and dashes'),
  note: z.string().optional(),
  board: z.enum(['sample', 'demo', 'fisika']),
  query: z.string().min(1),
  scope: z.union([z.strictObject({ clusterId: id }), z.strictObject({ nodeId: id })]).optional(),
  /** A node, a page of a file, or `{ "web": true }` when nothing in the course covers the query. */
  expect: z.union([z.strictObject({ node: id }), z.strictObject({ file: id, page: z.number().int().min(1) }), z.strictObject({ web: z.literal(true) })]),
})

export const SearchSetSchema = z.strictObject({
  name: z.string().min(1),
  kind: z.literal('search'),
  description: z.string().optional(),
  /** Lowest top-1 accuracy that passes, 0 to 1. */
  target: z.number().min(0).max(1).default(0.9),
  /** Pages of course files, by file id. */
  files: z.record(id, z.array(z.strictObject({ page: z.number().int().min(1), text: z.string().min(1) }))).default({}),
  /** Pages the boards' nodes cite, by node id, added to every board that has the node. */
  cites: z.record(id, z.array(z.strictObject({ file: id, page: z.number().int().min(1) }))).default({}),
  cases: z.array(SearchCaseSchema).min(1),
})
export type SearchSet = z.infer<typeof SearchSetSchema>
type SearchCase = SearchSet['cases'][number]

export function isSearchSetFile(file: string): boolean {
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return typeof data === 'object' && data !== null && (data as { kind?: unknown }).kind === 'search'
  } catch {
    return false
  }
}

export function loadSearchSet(file: string): SearchSet {
  const parsed = SearchSetSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  if (!parsed.success) throw new Error(`${file} is not a valid search set: ${describeIssues(parsed.error)}`)
  return parsed.data
}

export interface SearchCaseResult {
  id: string
  query: string
  expected: string
  got: string
  top1: boolean
  top3: boolean
}

export interface SearchSetResult {
  set: string
  target: number
  cases: SearchCaseResult[]
  top1: number
  top3: number
  pass: boolean
}

const label = (e: SearchCase['expect']) => ('node' in e ? `node ${e.node}` : 'file' in e ? `${e.file} p${e.page}` : 'web')
const hitLabel = (h: SearchHit | undefined) => (!h ? 'nothing' : h.source === 'board' ? `node ${h.nodeId}` : h.source === 'file' ? `${h.fileId} p${h.page}` : 'web')

/** The board with the set's citations added to its nodes. */
function citing(board: BoardSnapshot, cites: SearchSet['cites']): BoardSnapshot {
  return { ...board, nodes: board.nodes.map((n) => (cites[n.id] ? { ...n, sources: [...(n.sources ?? []), ...cites[n.id].map((c) => ({ fileId: c.file, page: c.page, kind: 'file' as const }))] } : n)) }
}

export async function runSearchCase(set: SearchSet, c: SearchCase): Promise<SearchCaseResult> {
  let asked = false
  const { results } = await search({ projectId: 'eval', boardId: 'eval', query: c.query, ...(c.scope ? { scope: c.scope } : {}) }, citing(FIND_BOARDS[c.board], set.cites), {
    embedder: null,
    chunksOf: async (fileId) => (set.files[fileId] ?? []).map((p, index) => ({ index, page: p.page, text: p.text })),
    web: async () => {
      asked = true
      return [{ title: 'Wikipedia', snippet: '', url: 'https://example.org/wiki' }]
    },
    signal: new AbortController().signal,
    logError: () => {},
  })
  const course = results.filter((h) => h.source !== 'web')
  const e = c.expect
  if ('web' in e) {
    const ok = asked && results.some((h) => h.source === 'web')
    return { id: c.id, query: c.query, expected: 'web', got: asked ? 'web' : hitLabel(course[0]), top1: ok, top3: ok }
  }
  const wanted = (h: SearchHit | undefined) => ('node' in e ? h?.source === 'board' && h.nodeId === e.node : h?.source === 'file' && h.fileId === e.file && h.page === e.page)
  return { id: c.id, query: c.query, expected: label(e), got: hitLabel(results[0]), top1: wanted(results[0]), top3: results.slice(0, 3).some(wanted) }
}

export async function runSearchSet(set: SearchSet): Promise<SearchSetResult> {
  const cases: SearchCaseResult[] = []
  for (const c of set.cases) cases.push(await runSearchCase(set, c))
  const share = (key: 'top1' | 'top3') => cases.filter((c) => c[key]).length / cases.length
  const top1 = share('top1')
  return { set: set.name, target: set.target, cases, top1, top3: share('top3'), pass: top1 >= set.target }
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`

export function formatSearchResult(result: SearchSetResult): string {
  const rows = result.cases.map((c) => [c.id, c.top1 ? 'pass' : 'MISS', c.top3 ? 'yes' : 'no', c.expected, c.got])
  const header = ['case', 'top-1', 'top-3', 'expected', 'got']
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()
  const hits = result.cases.filter((c) => c.top1).length
  const misses = result.cases.filter((c) => !c.top1)
  return [
    `Search set: ${result.set}`,
    '',
    line(header),
    ...rows.map(line),
    '',
    `Top-1: ${hits}/${result.cases.length} (${pct(result.top1)}), target ${pct(result.target)}: ${result.pass ? 'pass' : 'FAIL'}`,
    `Top-3: ${pct(result.top3)}`,
    ...(misses.length ? ['', 'Misses:', ...misses.map((c) => `  ${c.id}: "${c.query}" expected ${c.expected}, got ${c.got}`)] : []),
  ].join('\n')
}
