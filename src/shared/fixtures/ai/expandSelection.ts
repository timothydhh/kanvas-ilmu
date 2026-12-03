import { OP_SCHEMA_VERSION, type Op } from '../../ops'
import { demoBoard } from '../demoBoard'
import type { AiStreamRecording } from './index'

const ops: Op[] = [
  { op: 'add_node', id: 'sel-n1', clusterId: 'c1', kind: 'concept', title: 'BPE merge steps', x: 280, y: 490, data: { takeaway: 'Start from characters and keep merging the most frequent neighbouring pair into one token.' } },
  { op: 'add_edge', id: 'sel-e1', from: 'sel-n1', to: 'n1', label: 'part of' },
  { op: 'add_node', id: 'sel-n2', clusterId: 'c1', kind: 'concept', title: 'Why BPE handles rare words', x: 620, y: 490, data: { takeaway: 'An unseen word still splits into known sub-word pieces, so nothing becomes an unknown token.' } },
  { op: 'add_edge', id: 'sel-e2', from: 'sel-n2', to: 'n1', label: 'part of' },
]

/** "Explain" on a phrase highlighted in the brief of `Tokenization` (`demoBoard`): the new nodes are about the phrase and link to the node. */
export const expandNodeSelection: AiStreamRecording = {
  name: 'expand_node on a highlighted passage',
  board: demoBoard,
  request: { kind: 'expand_node', boardId: 'board-demo', baseVersion: 5, nodeId: 'n1', mode: 'deeper', selection: 'Byte-Pair Encoding (BPE)' },
  events: [
    { type: 'job', jobId: 'job-sel-1', batchId: 'batch-sel-1', kind: 'expand_node' },
    { type: 'progress', stage: 'ingest', fraction: 0.2 },
    { type: 'progress', stage: 'outline', fraction: 0.4 },
    { type: 'progress', stage: 'connect', fraction: 0.6 },
    { type: 'progress', stage: 'validate', fraction: 0.8 },
    { type: 'progress', stage: 'layout', fraction: 1 },
    { type: 'ops', ops },
    { type: 'usage', model: 'fixture', tokensIn: 405, tokensOut: 78 },
    {
      type: 'done',
      batch: {
        batchId: 'batch-sel-1', schemaVersion: OP_SCHEMA_VERSION, boardId: 'board-demo', author: { type: 'ai', id: 'job-sel-1' },
        ops, state: 'proposed', baseVersion: 5, createdAt: '2026-12-03T09:10:00Z',
      },
    },
  ],
}
