import type { AiStreamEvent } from '../../../../src/shared/ai'
import { checkBatch, type Op } from '../../../../src/shared/ops'
import type { BoardSnapshot } from '../../../../src/shared/types'
import type { EvalCase } from './evalSet'

/** One measured value. A `hard` check that fails fails the case. */
export interface Score {
  name: 'valid' | 'nodes' | 'duplicates' | 'dangling_edges'
  value: number
  pass: boolean
  hard: boolean
  detail?: string
}

type AddNode = Extract<Op, { op: 'add_node' }>
type AddEdge = Extract<Op, { op: 'add_edge' }>

const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

/** The stream ended in `done` and its batch passes `checkBatch` against the board. */
export function scoreValid(board: BoardSnapshot, events: AiStreamEvent[]): Score {
  const end = events[events.length - 1]
  if (end?.type !== 'done') {
    return { name: 'valid', value: 0, pass: false, hard: true, detail: end?.type === 'error' ? `${end.code}: ${end.message}` : 'no terminal event' }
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

export function scoreCase(board: BoardSnapshot, events: AiStreamEvent[], expected: EvalCase['expect']): Score[] {
  const ops = events.flatMap((e) => (e.type === 'ops' ? e.ops : []))
  return [scoreValid(board, events), scoreNodeCount(ops, expected.nodes), scoreDuplicates(board, ops, expected.maxDuplicateRate), scoreDanglingEdges(board, ops)]
}
