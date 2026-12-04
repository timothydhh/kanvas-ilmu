import { OP_SCHEMA_VERSION, type Op } from '../../ops'
import { demoBoard } from '../demoBoard'
import type { AiStreamRecording } from './index'

// The technical-term menu (LX10) on `demoBoard`. The answer is one message for the brief; a proposal follows only
// when something is worth keeping, else `done` carries null.

const explainOps: Op[] = [
  {
    op: 'add_node', id: 'term-n1', clusterId: 'c1', kind: 'concept', title: 'Byte-Pair Encoding (BPE)', x: 280, y: 490,
    data: { takeaway: 'Merges the most frequent neighbouring pair into one token, so rare words still split into known pieces.' },
  },
  { op: 'add_edge', id: 'term-e1', from: 'term-n1', to: 'n1', label: 'part of' },
]

/** "Explain" on a phrase in the brief of `Tokenization`: the answer, and the term as a new card linked to the node. */
export const explainTermExplain: AiStreamRecording = {
  name: 'explain_term: explain a phrase from the brief',
  board: demoBoard,
  request: { kind: 'explain_term', boardId: 'board-demo', baseVersion: 5, nodeId: 'n1', term: 'Byte-Pair Encoding (BPE)', action: 'explain' },
  events: [
    { type: 'job', jobId: 'job-term-1', batchId: 'batch-term-1', kind: 'explain_term' },
    { type: 'message_start', messageId: 'msg-term-1' },
    {
      type: 'message_delta', messageId: 'msg-term-1',
      text: 'Byte-Pair Encoding builds a vocabulary of sub-word pieces. It starts from single characters and keeps merging the most frequent neighbouring pair into a new token. A rare word then splits into pieces the model knows, instead of becoming an unknown token.',
    },
    { type: 'message_end', messageId: 'msg-term-1' },
    { type: 'ops', ops: explainOps },
    { type: 'usage', model: 'fixture', tokensIn: 610, tokensOut: 95 },
    {
      type: 'done',
      batch: {
        batchId: 'batch-term-1', schemaVersion: OP_SCHEMA_VERSION, boardId: 'board-demo', author: { type: 'ai', id: 'job-term-1' },
        ops: explainOps, state: 'proposed', baseVersion: 5, createdAt: '2026-12-04T09:10:00Z',
      },
    },
  ],
}

const compareOps: Op[] = [{ op: 'add_edge', id: 'term-e2', from: 'n5', to: 'n4', label: 'contrasts with' }]

/** "Compare with…" between the node's own term and another node on the board: no new card, one `contrasts with` link. */
export const explainTermCompare: AiStreamRecording = {
  name: 'explain_term: compare with a node on the board',
  board: demoBoard,
  request: { kind: 'explain_term', boardId: 'board-demo', baseVersion: 5, nodeId: 'n5', term: 'TF-IDF', action: 'compare', compareWith: 'One-Hot Encoding' },
  events: [
    { type: 'job', jobId: 'job-term-2', batchId: 'batch-term-2', kind: 'explain_term' },
    { type: 'message_start', messageId: 'msg-term-2' },
    {
      type: 'message_delta', messageId: 'msg-term-2',
      text: 'One-hot encoding only marks which word is present, one dimension per word. TF-IDF weighs each word by how often it appears in this document and how rare it is across all of them, so common words count less. Both give sparse vectors with one dimension per vocabulary word, and neither knows which words are similar.',
    },
    { type: 'message_end', messageId: 'msg-term-2' },
    { type: 'ops', ops: compareOps },
    { type: 'usage', model: 'fixture', tokensIn: 590, tokensOut: 88 },
    {
      type: 'done',
      batch: {
        batchId: 'batch-term-2', schemaVersion: OP_SCHEMA_VERSION, boardId: 'board-demo', author: { type: 'ai', id: 'job-term-2' },
        ops: compareOps, state: 'proposed', baseVersion: 5, createdAt: '2026-12-04T09:10:00Z',
      },
    },
  ],
}

/** "Related concepts" that board search answers alone: no model call, a highlight on the nodes, and no proposal. */
export const explainTermRelated: AiStreamRecording = {
  name: 'explain_term: related nodes found on the board',
  board: demoBoard,
  request: { kind: 'explain_term', boardId: 'board-demo', baseVersion: 5, nodeId: 'n1', term: 'tokens', action: 'related' },
  events: [
    { type: 'job', jobId: 'job-term-3', batchId: 'batch-term-3', kind: 'explain_term' },
    { type: 'message_start', messageId: 'msg-term-3' },
    { type: 'message_delta', messageId: 'msg-term-3', text: 'Related on your board: Attention, Transformer, Recurrent Networks, Word Embeddings.' },
    { type: 'message_end', messageId: 'msg-term-3' },
    { type: 'action', action: { kind: 'highlight', nodeIds: ['n8', 'n9', 'n7', 'n6'] } },
    { type: 'done', batch: null },
  ],
}
