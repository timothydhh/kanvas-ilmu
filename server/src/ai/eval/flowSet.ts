import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { AiStreamEvent, FriendAction } from '../../../../src/shared/ai'
import { demoBoard } from '../../../../src/shared/fixtures/demoBoard'
import { sampleBoard } from '../../../../src/shared/fixtures/sampleBoard'
import { applyOps, checkBatch, type OpBatch } from '../../../../src/shared/ops'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { toHttpError } from '../../errors'
import { describeIssues } from '../jobSchema'
import { MemoryAiPorts } from '../memoryPorts'
import type { ModelAdapter } from '../model'
import { prepareJob, streamJob } from '../runJob'
import type { RunOptions } from './run'

/**
 * Flow C eval (C2.3, Study Friend FR7 to FR10): scripted conversations on a fixed board. Each turn says something,
 * optionally with a selection or an attached file, and checks what came back: the actions, the chips, and the
 * proposal's ops, which must pass `checkBatch`. Mastery the turn sets is saved, as the client would, and a turn
 * can accept its proposal before the next one. On the fake model this checks the engine end to end.
 */

const BOARD_ID = 'eval-board'
const EVAL_USER = { id: 'eval-user' }
const BOARDS: Record<'empty' | 'demo' | 'sample', BoardSnapshot> = { empty: { clusters: [], nodes: [], edges: [] }, demo: demoBoard, sample: sampleBoard }
const MIME_BY_EXTENSION: Record<string, string> = { md: 'text/markdown', txt: 'text/plain' }

const id = z.string().min(1)
const status = z.enum(['new', 'learning', 'mastered', 'review'])

const TurnSchema = z.strictObject({
  say: z.string().min(1),
  select: z.strictObject({ nodeIds: z.array(id), clusterIds: z.array(id) }).optional(),
  /** Names from the case's `files`. */
  attach: z.array(z.string().min(1)).min(1).optional(),
  /** Accept this turn's proposal before the next turn. */
  accept: z.boolean().optional(),
  expect: z
    .strictObject({
      /** Every action event, in order. */
      actions: z.array(z.record(z.string(), z.unknown())).optional(),
      chips: z.number().int().min(0).optional(),
      /** null: no proposal. true: any proposal. Op counts: exactly these for the ops named. */
      proposal: z.union([z.null(), z.literal(true), z.record(z.string(), z.number().int().min(0))]).optional(),
      /** Some warning contains this. */
      warning: z.string().min(1).optional(),
    })
    .default({}),
})

export const FlowCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/, 'use lowercase letters, digits and dashes'),
  note: z.string().optional(),
  board: z.enum(['empty', 'demo', 'sample']).default('demo'),
  /** The user's private mastery before the first turn. */
  progress: z.record(z.string(), status).optional(),
  /** LX15 progress tracking. Leave out for "unknown", as before the setting exists. */
  tracking: z.boolean().optional(),
  files: z.array(z.strictObject({ name: z.string().min(1), mimeType: z.string().min(1).optional(), text: z.string() })).optional(),
  turns: z.array(TurnSchema).min(1),
})

export const FlowSetSchema = z.strictObject({
  name: z.string().min(1),
  /** Tells `npm run eval` this is a Flow C set. */
  kind: z.literal('friend_flow'),
  description: z.string().optional(),
  cases: z.array(FlowCaseSchema).min(1),
})

export type FlowCase = z.infer<typeof FlowCaseSchema>
export type FlowSet = z.infer<typeof FlowSetSchema>

export interface FlowCaseResult {
  id: string
  pass: boolean
  /** Turns run, up to the first that failed. */
  turns: number
  proposals: number
  tokens: number
  costUsd: number
  ms: number
  detail?: string
}

export interface FlowSetResult {
  set: string
  model: string
  cases: FlowCaseResult[]
  /** Cases left out because the run was told to stop, e.g. at its cost cap. */
  skipped: number
}

export function isFlowSetFile(file: string): boolean {
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return typeof data === 'object' && data !== null && (data as { kind?: unknown }).kind === 'friend_flow'
  } catch {
    return false // let the job-set loader report the bad file
  }
}

export function loadFlowSet(file: string): FlowSet {
  const parsed = FlowSetSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  if (!parsed.success) throw new Error(`${file} is not a valid Flow C set: ${describeIssues(parsed.error)}`)
  return parsed.data
}

/** One conversation on a fresh board, through the same prepareJob and streamJob as the route. */
export async function runFlowCase(c: FlowCase, model: ModelAdapter): Promise<FlowCaseResult> {
  const ports = new MemoryAiPorts()
  ports.addBoard(BOARD_ID, { snapshot: BOARDS[c.board], members: { [EVAL_USER.id]: 'owner' } })
  for (const [nodeId, s] of Object.entries(c.progress ?? {})) ports.setProgress(BOARD_ID, EVAL_USER.id, nodeId, s)
  if (c.tracking !== undefined) ports.setProgressTracking(BOARD_ID, EVAL_USER.id, c.tracking)
  const fileIds = new Map<string, string>()
  for (const [i, f] of (c.files ?? []).entries()) {
    const fileId = `eval-file-${i + 1}`
    fileIds.set(f.name, fileId)
    const mimeType = f.mimeType ?? MIME_BY_EXTENSION[f.name.split('.').pop() ?? ''] ?? 'application/octet-stream'
    ports.addFile({ id: fileId, name: f.name, mimeType, bytes: new TextEncoder().encode(f.text), readers: [EVAL_USER.id] })
  }

  const started = performance.now()
  let conversationId: string | null = null
  let proposals = 0
  let tokens = 0
  let costUsd = 0
  const end = (turns: number, detail?: string): FlowCaseResult => ({
    id: c.id,
    pass: !detail,
    turns,
    proposals,
    tokens,
    costUsd,
    ms: Math.round(performance.now() - started),
    ...(detail ? { detail } : {}),
  })

  for (const [i, t] of c.turns.entries()) {
    const n = i + 1
    const board = await ports.boards.get(EVAL_USER, BOARD_ID)
    const attachments = (t.attach ?? []).map((name) => ({ fileId: fileIds.get(name) ?? name }))
    const events: AiStreamEvent[] = []
    try {
      const request = { kind: 'chat' as const, boardId: BOARD_ID, baseVersion: board.version, conversationId, message: t.say, ...(t.select ? { selection: t.select } : {}), ...(attachments.length ? { attachments } : {}) }
      const job = await prepareJob(EVAL_USER, request, ports)
      for await (const e of streamJob(job, undefined, { ports, model, logError: () => {} })) events.push(e)
    } catch (err) {
      const known = toHttpError(err)
      return end(n, `turn ${n}: ${known ? `${known.code}: ${known.message}` : String(err)}`)
    }
    for (const e of events) {
      if (e.type === 'job' && e.conversationId) conversationId = e.conversationId
      if (e.type === 'usage') {
        tokens += e.tokensIn + e.tokensOut
        costUsd += e.costUsd ?? 0
      }
      // The client saves mastery as soon as the action arrives.
      if (e.type === 'action' && e.action.kind === 'set_mastery') ports.setProgress(BOARD_ID, EVAL_USER.id, e.action.nodeId, e.action.status)
    }
    const last = events[events.length - 1]
    if (last?.type !== 'done') return end(n, `turn ${n}: ${last?.type === 'error' ? `${last.code}: ${last.message}` : 'no terminal event'}`)
    if (last.batch) proposals++
    const problem = checkTurn(t.expect, events, last.batch, board.snapshot)
    if (problem) return end(n, `turn ${n}: ${problem}`)
    if (t.accept && last.batch) ports.setBoard(BOARD_ID, applyOps(board.snapshot, last.batch.ops), board.version + 1)
  }
  return end(c.turns.length)
}

function checkTurn(expect: z.infer<typeof TurnSchema>['expect'], events: AiStreamEvent[], batch: OpBatch | null, board: BoardSnapshot): string | null {
  if (batch) {
    const checked = checkBatch(board, batch)
    if (!checked.ok) return `the proposal fails checkBatch: ${checked.errors[0]?.message}`
  }
  const actions: FriendAction[] = events.flatMap((e) => (e.type === 'action' ? [e.action] : []))
  if (expect.actions && !isDeepStrictEqual(actions, expect.actions)) return `actions ${JSON.stringify(actions)}, expected ${JSON.stringify(expect.actions)}`
  const chips = events.reduce((sum, e) => sum + (e.type === 'choices' ? e.options.length : 0), 0)
  if (expect.chips !== undefined && chips !== expect.chips) return `${chips} chips, expected ${expect.chips}`
  if (expect.proposal === null && batch) return `a proposal of ${batch.ops.length} ops, expected none`
  if (expect.proposal !== undefined && expect.proposal !== null && !batch) return 'no proposal'
  if (expect.proposal && expect.proposal !== true && batch) {
    for (const [op, count] of Object.entries(expect.proposal)) {
      const got = batch.ops.filter((o) => o.op === op).length
      if (got !== count) return `${got} ${op} ops, expected ${count}`
    }
  }
  const warnings = events.flatMap((e) => (e.type === 'warning' ? [e.message] : []))
  if (expect.warning && !warnings.some((w) => w.includes(expect.warning!))) return `no warning with "${expect.warning}" (got ${JSON.stringify(warnings)})`
  return null
}

export async function runFlowSet(set: FlowSet, model: ModelAdapter, options: RunOptions = {}): Promise<FlowSetResult> {
  const cases: FlowCaseResult[] = []
  for (const c of set.cases) {
    if (options.stop?.()) break
    cases.push(await runFlowCase(c, model))
  }
  return { set: set.name, model: model.model, cases, skipped: set.cases.length - cases.length }
}

/** A plain-text table and the pass count, then why each failed case failed. */
export function formatFlowResult(result: FlowSetResult): string {
  const rows = result.cases.map((c) => [c.id, c.pass ? 'pass' : 'FAIL', String(c.turns), String(c.proposals), String(c.tokens), String(c.ms)])
  const header = ['case', 'result', 'turns', 'proposals', 'tokens', 'ms']
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()
  const passed = result.cases.filter((c) => c.pass).length
  const tokens = result.cases.reduce((sum, c) => sum + c.tokens, 0)
  const cost = result.cases.reduce((sum, c) => sum + c.costUsd, 0)
  const out = [
    `Flow C set: ${result.set} (model ${result.model})`,
    '',
    line(header),
    ...rows.map(line),
    '',
    `Total: ${passed}/${result.cases.length} conversations went as expected${result.skipped ? ` (${result.skipped} not run)` : ''}; ${tokens} tokens, $${cost.toFixed(4)}`,
  ]
  const failures = result.cases.filter((c) => !c.pass)
  if (failures.length) out.push('', 'Failed cases:', ...failures.map((c) => `  ${c.id}: ${c.detail ?? 'failed'}`))
  return out.join('\n')
}
