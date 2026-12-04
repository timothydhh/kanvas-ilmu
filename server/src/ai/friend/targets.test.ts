import { describe, expect, it } from 'vitest'
import { demoBoard } from '../../../../src/shared/fixtures/demoBoard'
import { applyOps, checkBatch, LIMITS, OP_SCHEMA_VERSION, type Op } from '../../../../src/shared/ops'
import type { AiMessage, MessageAction } from '../ports'
import { lastPointedNode, pendingQuiz, pendingUpload, stateOf, stored, tappedChip } from './state'
import { compareOps, resolveTarget } from './targets'

const msg = (role: AiMessage['role'], actions: MessageAction[] = [], text = 't'): AiMessage => ({ id: `m-${Math.random()}`, conversationId: 'c', role, text, actions, batchId: null, createdAt: '2026-12-04T00:00:00Z' })
const focus = (nodeId: string): MessageAction => ({ kind: 'focus', target: { nodeId } })
const nodeOf = (id: string) => demoBoard.nodes.find((n) => n.id === id)!
let n = 0
const newId = (prefix: string) => `${prefix}-${++n}`

describe('resolveTarget (Friend FR8, FR9)', () => {
  const none = { snapshot: demoBoard, history: [] as AiMessage[] }

  it('takes the named thing first, then the selection, then the node Friend last pointed at', () => {
    const history = [msg('friend', [focus('n4')])]
    const selection = { nodeIds: ['n2'], clusterIds: [] }
    expect(resolveTarget({ ...none, query: 'attention', selection, history }, { boxes: false })).toMatchObject({ kind: 'node', node: { id: 'n8' } })
    expect(resolveTarget({ ...none, query: 'it, but simpler', selection, history }, { boxes: false })).toMatchObject({ kind: 'node', node: { id: 'n2' } })
    expect(resolveTarget({ ...none, history }, { boxes: false })).toMatchObject({ kind: 'node', node: { id: 'n4' } })
  })

  it('gives a box only to requests that can take one', () => {
    expect(resolveTarget({ ...none, query: 'the evaluation box' }, { boxes: true })).toMatchObject({ kind: 'box', box: { id: 'c4' } })
    expect(resolveTarget({ ...none, selection: { nodeIds: [], clusterIds: ['c2'] } }, { boxes: true })).toMatchObject({ kind: 'box', box: { id: 'c2' } })
    expect(resolveTarget({ ...none, selection: { nodeIds: [], clusterIds: ['c2'] } }, { boxes: false })).toBeNull()
    expect(resolveTarget({ ...none, selection: { nodeIds: ['n9', 'n7'], clusterIds: [] } }, { boxes: true })).toMatchObject({ kind: 'nodes' })
  })

  it('is null when nothing is named, selected or pointed at', () => {
    expect(resolveTarget({ ...none, query: 'photosynthesis', selection: { nodeIds: ['gone'], clusterIds: [] } }, { boxes: true })).toBeNull()
  })
})

describe('compareOps (Friend FR8)', () => {
  const batch = (ops: Op[]) => ({ batchId: 'b', schemaVersion: OP_SCHEMA_VERSION, boardId: 'b1', author: { type: 'ai', id: 'j' }, ops, state: 'proposed', baseVersion: 1, createdAt: '2026-12-04T00:00:00Z' })

  it("proposes a 'contrasts with' link and a note between the two, in their box when they share one", () => {
    const ops = compareOps(demoBoard, nodeOf('n7'), nodeOf('n8'), 'RNNs read one token at a time; attention looks at all of them.', newId)
    expect(ops).toEqual([
      { op: 'add_node', id: expect.any(String), clusterId: 'c3', kind: 'note', title: 'Recurrent Networks vs Attention', x: 2300, y: 640, data: { content: 'RNNs read one token at a time; attention looks at all of them.' } },
      { op: 'add_edge', id: expect.any(String), from: 'n7', to: 'n8', label: 'contrasts with' },
    ])
    expect(checkBatch(demoBoard, batch(ops)).ok).toBe(true)
  })

  it('leaves a note between two boxes loose, keeps it in the world, and adds nothing already there', () => {
    const far = { ...nodeOf('n12'), y: LIMITS.world.maxY }
    expect(compareOps(demoBoard, nodeOf('n1'), far, 'Different.', newId)[0]).toMatchObject({ clusterId: null, y: LIMITS.world.maxY })
    const done = applyOps(demoBoard, compareOps(demoBoard, nodeOf('n7'), nodeOf('n8'), 'Note.', newId))
    expect(compareOps(done, nodeOf('n8'), nodeOf('n7'), 'Note.', newId)).toEqual([])
    expect(compareOps(demoBoard, nodeOf('n7'), nodeOf('n8'), undefined, newId)).toEqual([{ op: 'add_edge', id: expect.any(String), from: 'n7', to: 'n8', label: 'contrasts with' }])
  })
})

describe('Friend state between turns (FR9, FR10)', () => {
  const quiz = stored({ kind: 'quiz', scope: ['n1'], asked: ['n1'], graded: 0, right: 0, nodeId: 'n1', q: 'Q?', options: ['a', 'b'], answer: 0 })
  const upload = stored({ kind: 'upload', fileId: 'f1', name: 'notes.md' })

  it('reads a quiz back only from the last Friend message', () => {
    expect(pendingQuiz([msg('friend', [quiz]), msg('user')])).toMatchObject({ nodeId: 'n1' })
    expect(pendingQuiz([msg('friend', [quiz]), msg('user'), msg('friend')])).toBeNull()
  })

  it('ignores state that no longer parses', () => {
    expect(stateOf(msg('friend', [{ kind: 'friend_state', state: { kind: 'quiz', q: 1 } }]))).toBeNull()
  })

  it('keeps an upload open for a few messages, until a merge choice is acted on', () => {
    expect(pendingUpload([msg('friend', [upload]), msg('user'), msg('friend')])).toMatchObject({ upload: { fileId: 'f1' } })
    expect(pendingUpload([msg('friend', [upload]), msg('friend', [stored({ kind: 'merged', fileId: 'f1' })])])).toBeNull()
    expect(pendingUpload([msg('friend', [upload]), msg('friend'), msg('friend'), msg('friend')])).toBeNull()
  })

  it('finds what Friend last pointed at, if it is still on the board', () => {
    expect(lastPointedNode([msg('friend', [focus('n3')]), msg('user'), msg('friend', [quiz])], demoBoard)).toBe('n1')
    expect(lastPointedNode([msg('friend', [focus('gone')])], demoBoard)).toBeNull()
  })

  it('reads a chip tap from its label, whatever the case or end punctuation', () => {
    const chips = msg('friend', [{ kind: 'choices', options: [{ id: 'keep', label: 'Keep both' }, { id: 'replace', label: 'Ganti peta awal' }] }])
    expect(tappedChip(chips, 'keep BOTH!')).toBe('keep')
    expect(tappedChip(chips, 'ganti peta awal')).toBe('replace')
    expect(tappedChip(chips, 'keep both maps please')).toBeNull()
  })
})
