import { OP_SCHEMA_VERSION, type Op } from '../../ops'
import { sampleBoard } from '../sampleBoard'
import type { AiStreamRecording } from './index'

const ops: Op[] = [
  { op: 'add_node', id: 'exp-n1', clusterId: 'c1', kind: 'concept', title: 'Worked example of Node a', x: 50, y: 260, data: { takeaway: 'Node a applied step by step.' } },
  { op: 'add_node', id: 'exp-n2', clusterId: 'c1', kind: 'concept', title: 'Everyday example of Node a', x: 350, y: 260, data: { takeaway: 'Where Node a shows up outside class.' } },
  { op: 'add_edge', id: 'exp-e1', from: 'exp-n1', to: 'a', label: 'example of' },
  { op: 'add_edge', id: 'exp-e2', from: 'exp-n2', to: 'a', label: 'example of' },
]

/** Examples for node `a` of `sampleBoard`, with a non-fatal warning on the way. */
export const expandNodeExample: AiStreamRecording = {
  name: 'expand_node with examples',
  board: sampleBoard,
  request: { kind: 'expand_node', boardId: 'board-sample', baseVersion: 3, nodeId: 'a', mode: 'example' },
  events: [
    { type: 'job', jobId: 'job-exp-1', batchId: 'batch-exp-1', kind: 'expand_node' },
    { type: 'progress', stage: 'outline', fraction: 0.4 },
    { type: 'progress', stage: 'validate', fraction: 0.8 },
    { type: 'warning', message: 'Dropped 1 example that repeated an existing node.' },
    { type: 'progress', stage: 'layout', fraction: 1 },
    { type: 'ops', ops },
    { type: 'usage', model: 'fixture', tokensIn: 260, tokensOut: 140 },
    {
      type: 'done',
      batch: {
        batchId: 'batch-exp-1', schemaVersion: OP_SCHEMA_VERSION, boardId: 'board-sample', author: { type: 'ai', id: 'job-exp-1' },
        ops, state: 'proposed', baseVersion: 3, createdAt: '2026-12-03T09:05:00Z',
      },
    },
  ],
}
