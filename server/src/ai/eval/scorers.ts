import type { AiJobKind, AiStreamEvent } from '../../../../src/shared/ai'
import { checkBatch, type Op } from '../../../../src/shared/ops'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { CHECK_LABEL } from '../stream/checks'
import type { EvalCase } from './evalSet'

/** One measured value. A `hard` check that fails fails the case. */
export interface Score {
  name: 'valid' | 'nodes' | 'duplicates' | 'dangling_edges' | 'answer' | 'checks' | 'kept'
  value: number
  pass: boolean
  hard: boolean
  detail?: string
}

type AddNode = Extract<Op, { op: 'add_node' }>
type AddEdge = Extract<Op, { op: 'add_edge' }>

const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

// C-3 lets these end with `done: null` when they propose nothing.
const MAY_PROPOSE_NOTHING = new Set<AiJobKind>(['chat', 'explain_term'])

const kindOf = (events: AiStreamEvent[]) => (events[0]?.type === 'job' ? events[0].kind : undefined)

/** The stream ended in `done` and its batch passes `checkBatch` against the board. Only some kinds may end with no batch. */
export function scoreValid(board: BoardSnapshot, events: AiStreamEvent[]): Score {
  const end = events[events.length - 1]
  if (end?.type !== 'done') {
    return { name: 'valid', value: 0, pass: false, hard: true, detail: end?.type === 'error' ? `${end.code}: ${end.message}` : 'no terminal event' }
  }
  if (end.batch === null) {
    const kind = kindOf(events)
    return kind && MAY_PROPOSE_NOTHING.has(kind) ? { name: 'valid', value: 1, pass: true, hard: true } : { name: 'valid', value: 0, pass: false, hard: true, detail: 'no proposal' }
  }
  const checked = checkBatch(board, end.batch)
  return checked.ok
    ? { name: 'valid', value: 1, pass: true, hard: true }
    : { name: 'valid', value: 0, pass: false, hard: true, detail: checked.errors[0]?.message }
}

export function scoreNodeCount(ops: Op[], expected: EvalCase['expect']['nodes']): Score {
  const value = ops.filter((o) => o.op === 'add_node').length
  if (!expected) return { name: 'nodes', value, pass: true, hard: false }
  const [min, max] = expected
  const pass = value >= min && value <= max
  return { name: 'nodes', value, pass, hard: true, ...(pass ? {} : { detail: `${value} nodes, expected ${min} to ${max}` }) }
}

/** Share of new nodes whose title repeats an existing node or an earlier new one. */
export function scoreDuplicates(board: BoardSnapshot, ops: Op[], maxRate: number): Score {
  const seen = new Set(board.nodes.map((n) => normalize(n.title)))
  const added = ops.filter((o): o is AddNode => o.op === 'add_node')
  let repeats = 0
  for (const n of added) {
    const t = normalize(n.title)
    if (seen.has(t)) repeats++
    seen.add(t)
  }
  const value = added.length ? repeats / added.length : 0
  const pass = value <= maxRate
  return { name: 'duplicates', value, pass, hard: true, ...(pass ? {} : { detail: `${repeats} repeated ${repeats === 1 ? 'title' : 'titles'}` }) }
}

/** Edges whose ends are neither on the board nor added by the proposal. */
export function scoreDanglingEdges(board: BoardSnapshot, ops: Op[]): Score {
  const ids = new Set([...board.nodes.map((n) => n.id), ...ops.flatMap((o) => (o.op === 'add_node' ? [o.id] : []))])
  const value = ops.filter((o): o is AddEdge => o.op === 'add_edge' && (!ids.has(o.from) || !ids.has(o.to))).length
  return { name: 'dangling_edges', value, pass: value === 0, hard: true }
}

/** A term answer (LX10) shows text in the brief, so its stream needs a message with some text. */
export function scoreAnswer(events: AiStreamEvent[]): Score {
  const chars = events.reduce((sum, e) => sum + (e.type === 'message_delta' ? e.text.trim().length : 0), 0)
  const pass = chars > 0 && events.some((e) => e.type === 'message_end')
  return { name: 'answer', value: chars, pass, hard: true, ...(pass ? {} : { detail: 'no answer text' }) }
}

/** Ids of the check notes (LX27): the nodes a `check` edge starts from. */
function checkNotes(ops: Op[]): Set<string> {
  return new Set(ops.flatMap((o) => (o.op === 'add_edge' && o.label === 'custom' && o.customLabel === CHECK_LABEL ? [o.from] : [])))
}

/** How many discrepancy notes the proposal adds. */
export function scoreChecks(ops: Op[], expected: EvalCase['expect']['checks']): Score {
  const value = checkNotes(ops).size
  if (!expected) return { name: 'checks', value, pass: true, hard: false }
  const [min, max] = expected
  const pass = value >= min && value <= max
  return { name: 'checks', value, pass, hard: true, ...(pass ? {} : { detail: `${value} ${value === 1 ? 'check' : 'checks'}, expected ${min} to ${max}` }) }
}

/** New concept nodes that say the alternative to the material, i.e. replaced it instead of flagging it. */
export function scoreKept(ops: Op[], alternative: string): Score {
  const notes = checkNotes(ops)
  const said = normalize(alternative)
  const replaced = ops.filter((o): o is AddNode => o.op === 'add_node' && !notes.has(o.id) && normalize([o.title, o.data?.takeaway ?? '', o.data?.content ?? ''].join(' ')).includes(said))
  const value = replaced.length
  return { name: 'kept', value, pass: value === 0, hard: true, ...(value ? { detail: `${value} ${value === 1 ? 'node says' : 'nodes say'} "${alternative}" instead of the material` } : {}) }
}

export function scoreCase(board: BoardSnapshot, events: AiStreamEvent[], expected: EvalCase['expect']): Score[] {
  const ops = events.flatMap((e) => (e.type === 'ops' ? e.ops : []))
  const scores = [
    scoreValid(board, events),
    scoreNodeCount(ops, expected.nodes),
    scoreDuplicates(board, ops, expected.maxDuplicateRate),
    scoreDanglingEdges(board, ops),
    scoreChecks(ops, expected.checks),
    ...(expected.notReplacedBy ? [scoreKept(ops, expected.notReplacedBy)] : []),
  ]
  return kindOf(events) === 'explain_term' ? [...scores, scoreAnswer(events)] : scores
}
