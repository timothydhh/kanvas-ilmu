import { OP_SCHEMA_VERSION, type Op } from '../../ops'
import type { AiStreamRecording } from './index'

const emptyBoard = { clusters: [], nodes: [], edges: [] }

/** Turn 1 of Study Friend flow A: a goal, answered with a clarifying question and chips. */
export const friendClarify: AiStreamRecording = {
  name: 'Friend chat: clarifying question',
  board: emptyBoard,
  request: {
    kind: 'chat', boardId: 'board-1', baseVersion: 0, conversationId: null,
    message: 'I have a biology exam on photosynthesis soon. Can you help me make a map?',
  },
  events: [
    { type: 'job', jobId: 'job-chat-1', batchId: 'batch-chat-1', kind: 'chat', conversationId: 'conv-1' },
    { type: 'message_start', messageId: 'msg-1' },
    { type: 'message_delta', messageId: 'msg-1', text: 'Sure. ' },
    { type: 'message_delta', messageId: 'msg-1', text: 'To pick the right depth, ' },
    { type: 'message_delta', messageId: 'msg-1', text: 'which parts does your exam cover?' },
    { type: 'message_end', messageId: 'msg-1' },
    {
      type: 'choices', messageId: 'msg-1', multi: true,
      options: [
        { id: 'light', label: 'Light-dependent reactions' },
        { id: 'calvin', label: 'Calvin cycle' },
        { id: 'factors', label: 'Limiting factors' },
        { id: 'all', label: 'All of it' },
      ],
    },
    { type: 'usage', model: 'fixture', tokensIn: 90, tokensOut: 30 },
    { type: 'done', batch: null },
  ],
}

const ops: Op[] = [
  { op: 'add_cluster', id: 'chat-c1', name: 'Photosynthesis exam', theme: 'amber', x: 0, y: 0, w: 700, h: 400 },
  { op: 'add_node', id: 'chat-n1', clusterId: 'chat-c1', kind: 'concept', title: 'Light-dependent reactions', x: 40, y: 100, data: { takeaway: 'Use light to make ATP and NADPH, and release oxygen.' } },
  { op: 'add_node', id: 'chat-n2', clusterId: 'chat-c1', kind: 'concept', title: 'ATP and NADPH', x: 380, y: 100, data: { takeaway: 'Carry energy into the Calvin cycle.' } },
  { op: 'add_node', id: 'chat-n3', clusterId: 'chat-c1', kind: 'concept', title: 'Calvin cycle', x: 40, y: 240, data: { takeaway: 'Turns carbon dioxide into sugar.' } },
  { op: 'add_edge', id: 'chat-e1', from: 'chat-n1', to: 'chat-n3', label: 'prerequisite of' },
  { op: 'add_edge', id: 'chat-e2', from: 'chat-n2', to: 'chat-n3', label: 'used in' },
]

/** Turn 2: the picked chips come back as the message, and Friend proposes a starter map. */
export const friendStarterMap: AiStreamRecording = {
  name: 'Friend chat: starter map',
  board: emptyBoard,
  request: { kind: 'chat', boardId: 'board-1', baseVersion: 0, conversationId: 'conv-1', message: 'Light-dependent reactions, Calvin cycle' },
  events: [
    { type: 'job', jobId: 'job-chat-2', batchId: 'batch-chat-2', kind: 'chat', conversationId: 'conv-1' },
    { type: 'message_start', messageId: 'msg-2' },
    { type: 'message_delta', messageId: 'msg-2', text: 'Here is a starter map for the two parts you picked. ' },
    { type: 'message_delta', messageId: 'msg-2', text: 'Accept the cards you want to keep.' },
    { type: 'message_end', messageId: 'msg-2' },
    { type: 'progress', stage: 'outline', fraction: 0.25 },
    { type: 'progress', stage: 'connect', fraction: 0.5 },
    { type: 'progress', stage: 'validate', fraction: 0.75 },
    { type: 'progress', stage: 'layout', fraction: 1 },
    { type: 'ops', ops },
    // Points the camera at the proposed box, so the user sees the ghost cards.
    { type: 'action', action: { kind: 'focus', target: { clusterId: 'chat-c1' } } },
    { type: 'usage', model: 'fixture', tokensIn: 410, tokensOut: 260 },
    {
      type: 'done',
      batch: {
        batchId: 'batch-chat-2', schemaVersion: OP_SCHEMA_VERSION, boardId: 'board-1', author: { type: 'ai', id: 'job-chat-2' },
        ops, state: 'proposed', baseVersion: 0, createdAt: '2026-12-03T09:10:00Z',
      },
    },
  ],
}
