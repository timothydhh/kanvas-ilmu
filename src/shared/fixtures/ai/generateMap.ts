import { OP_SCHEMA_VERSION, type Op } from '../../ops'
import type { AiStreamRecording } from './index'

const first: Op[] = [
  { op: 'add_cluster', id: 'map-c1', name: 'Photosynthesis', theme: 'emerald', x: 0, y: 0, w: 700, h: 540 },
  { op: 'add_node', id: 'map-n1', clusterId: 'map-c1', kind: 'concept', title: 'Chlorophyll', x: 40, y: 100, data: { takeaway: 'The green pigment in chloroplasts that absorbs light.' } },
  { op: 'add_node', id: 'map-n2', clusterId: 'map-c1', kind: 'concept', title: 'Light-dependent reactions', x: 380, y: 100, data: { takeaway: 'Use light to split water, release oxygen, and make ATP and NADPH.' } },
  { op: 'add_node', id: 'map-n3', clusterId: 'map-c1', kind: 'concept', title: 'ATP and NADPH', x: 40, y: 240, data: { takeaway: 'Carry energy from the light reactions to the Calvin cycle.' } },
]
const second: Op[] = [
  { op: 'add_node', id: 'map-n4', clusterId: 'map-c1', kind: 'concept', title: 'Calvin cycle', x: 380, y: 240, data: { takeaway: 'Fixes carbon dioxide into sugar using ATP and NADPH.' } },
  { op: 'add_node', id: 'map-n5', clusterId: 'map-c1', kind: 'concept', title: 'Glucose', x: 40, y: 380, data: { takeaway: 'The sugar the plant builds from the Calvin cycle output.' } },
  { op: 'add_edge', id: 'map-e1', from: 'map-n1', to: 'map-n2', label: 'used in' },
  { op: 'add_edge', id: 'map-e2', from: 'map-n2', to: 'map-n4', label: 'prerequisite of' },
  { op: 'add_edge', id: 'map-e3', from: 'map-n3', to: 'map-n4', label: 'used in' },
]

/** A new user's first map, from a topic, on an empty board. */
export const generateMapTopic: AiStreamRecording = {
  name: 'generate_map from a topic',
  board: { clusters: [], nodes: [], edges: [] },
  request: { kind: 'generate_map', boardId: 'board-1', baseVersion: 0, input: { kind: 'topic', topic: 'Photosynthesis' } },
  events: [
    { type: 'job', jobId: 'job-map-1', batchId: 'batch-map-1', kind: 'generate_map' },
    { type: 'progress', stage: 'outline', message: 'Outlining Photosynthesis', fraction: 0.25 },
    { type: 'progress', stage: 'connect', fraction: 0.5 },
    { type: 'progress', stage: 'validate', fraction: 0.75 },
    { type: 'progress', stage: 'layout', fraction: 1 },
    { type: 'ops', ops: first },
    { type: 'ops', ops: second },
    { type: 'usage', model: 'fixture', tokensIn: 180, tokensOut: 420 },
    {
      type: 'done',
      batch: {
        batchId: 'batch-map-1', schemaVersion: OP_SCHEMA_VERSION, boardId: 'board-1', author: { type: 'ai', id: 'job-map-1' },
        ops: [...first, ...second], state: 'proposed', baseVersion: 0, createdAt: '2026-12-03T09:00:00Z',
      },
    },
  ],
}
