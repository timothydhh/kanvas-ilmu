import { beforeEach, describe, expect, it } from 'vitest'
import type { Op, OpBatch } from '../../../src/shared/ops'
import { node, sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { HttpError } from '../errors'
import { InMemoryBoardRepo, VersionConflictError } from './repo'
import { submitOps } from './submitOps'

const BOARD = 'board-1'
let repo: InMemoryBoardRepo
let seq = 0

const batch = (ops: Op[], over: Partial<OpBatch> = {}): OpBatch => ({
  batchId: `batch-${++seq}`,
  schemaVersion: 1,
  boardId: BOARD,
  author: { type: 'user', id: 'someone-else' },
  ops,
  state: 'applied',
  baseVersion: 0,
  createdAt: '2026-12-02T10:00:00Z',
  ...over,
})

const addNode = (id: string): Op => {
  const { id: _id, clusterId, kind, title, x, y } = node(id)
  return { op: 'add_node', id, clusterId, kind, title, x, y }
}

const ctx = () => ({ repo, userId: 'user-1' })

async function rejects(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(HttpError)
  expect((err as HttpError).code).toBe(code)
  return err as HttpError
}

beforeEach(() => {
  repo = new InMemoryBoardRepo()
  repo.create(BOARD, sampleBoard)
})

describe('submitOps', () => {
  it('applies a valid batch and bumps the version', async () => {
    const res = await submitOps(ctx(), BOARD, batch([addNode('n1')]))
    expect(res).toEqual({ version: 1, duplicate: false })
    const board = await repo.getBoard(BOARD)
    expect(board?.version).toBe(1)
    expect(board?.snapshot.nodes.map((n) => n.id)).toContain('n1')
  })

  it('is idempotent by batchId', async () => {
    const b = batch([addNode('n1')])
    await submitOps(ctx(), BOARD, b)
    const again = await submitOps(ctx(), BOARD, b)
    expect(again).toEqual({ version: 1, duplicate: true })
    expect(repo.log(BOARD)).toHaveLength(1)
  })

  it('replaces a user author with the authenticated user, keeps ai authors', async () => {
    await submitOps(ctx(), BOARD, batch([addNode('n1')]))
    await submitOps(ctx(), BOARD, batch([addNode('n2')], { baseVersion: 1, author: { type: 'ai', id: 'job-9' } }))
    expect(repo.log(BOARD).map((b) => b.author)).toEqual([
      { type: 'user', id: 'user-1' },
      { type: 'ai', id: 'job-9' },
    ])
  })

  it('rejects invalid batches with the shared validation errors', async () => {
    const err = await rejects(submitOps(ctx(), BOARD, batch([{ op: 'delete_node', id: 'missing' }])), 'invalid_batch')
    expect(err.batchErrors).toEqual([expect.objectContaining({ code: 'missing_node', opIndex: 0 })])
    expect((await repo.getBoard(BOARD))?.version).toBe(0)
  })

  it('rejects a cycle among prerequisite edges', async () => {
    const cyc: Op = { op: 'add_edge', id: 'e3', from: 'c', to: 'a', label: 'prerequisite of' }
    const err = await rejects(submitOps(ctx(), BOARD, batch([cyc])), 'invalid_batch')
    expect(err.batchErrors).toEqual([expect.objectContaining({ code: 'cycle' })])
  })

  it('accepts a stale batch that still applies', async () => {
    await submitOps(ctx(), BOARD, batch([addNode('n1')]))
    const res = await submitOps(ctx(), BOARD, batch([addNode('n2')], { baseVersion: 0 }))
    expect(res).toEqual({ version: 2, duplicate: false })
  })

  it('reports conflict when a stale batch no longer applies', async () => {
    await submitOps(ctx(), BOARD, batch([{ op: 'delete_node', id: 'b' }]))
    const err = await rejects(
      submitOps(ctx(), BOARD, batch([{ op: 'update_node', id: 'b', patch: { title: 'Renamed' } }], { baseVersion: 0 })),
      'conflict',
    )
    expect(err.toBody().retryable).toBe(true)
  })

  it('rejects a baseVersion from the future', async () => {
    await rejects(submitOps(ctx(), BOARD, batch([addNode('n1')], { baseVersion: 5 })), 'invalid_input')
  })

  it('rejects mismatched board ids, non-applied state, and non-objects', async () => {
    await rejects(submitOps(ctx(), BOARD, batch([addNode('n1')], { boardId: 'other' })), 'invalid_input')
    await rejects(submitOps(ctx(), BOARD, batch([addNode('n1')], { state: 'proposed' })), 'invalid_input')
    await rejects(submitOps(ctx(), BOARD, 'nope'), 'invalid_input')
    await rejects(submitOps(ctx(), BOARD, [batch([addNode('n1')])]), 'invalid_input')
  })

  it('returns not_found for a missing board', async () => {
    await rejects(submitOps(ctx(), 'nope', batch([addNode('n1')], { boardId: 'nope' })), 'not_found')
  })

  it('retries when another write wins the race, then revalidates', async () => {
    // First append attempt loses a race: someone else's batch lands in between.
    const realAppend = repo.append.bind(repo)
    let raced = false
    repo.append = async (boardId, expected, b, fp, snap) => {
      if (!raced) {
        raced = true
        await realAppend(boardId, expected, batch([addNode('other')]), 'other-fp', { ...snap, nodes: [...sampleBoard.nodes, node('other')] })
        throw new VersionConflictError(boardId, expected)
      }
      return realAppend(boardId, expected, b, fp, snap)
    }
    const res = await submitOps(ctx(), BOARD, batch([addNode('n1')]))
    expect(res).toEqual({ version: 2, duplicate: false })
    const ids = (await repo.getBoard(BOARD))?.snapshot.nodes.map((n) => n.id)
    expect(ids).toEqual(expect.arrayContaining(['other', 'n1']))
  })

  it('gives up with conflict after repeated races', async () => {
    repo.append = async (boardId, expected) => {
      throw new VersionConflictError(boardId, expected)
    }
    await rejects(submitOps({ ...ctx(), maxAttempts: 2 }, BOARD, batch([addNode('n1')])), 'conflict')
  })

  it('rejects a batchId reused for different ops instead of dropping them', async () => {
    await submitOps(ctx(), BOARD, batch([addNode('n1')], { batchId: 'k1' }))
    const err = await rejects(submitOps(ctx(), BOARD, batch([addNode('n2')], { batchId: 'k1', baseVersion: 1 })), 'invalid_input')
    expect(err.message).toMatch(/already used for different ops/)
    expect((await repo.getBoard(BOARD))?.snapshot.nodes.map((n) => n.id)).not.toContain('n2')
  })

  it('treats the same ops with different key order or createdAt as the same batch', async () => {
    const first = batch([{ op: 'update_node', id: 'a', patch: { title: 'A', kind: 'note' } }], { batchId: 'k1' })
    await submitOps(ctx(), BOARD, first)
    const again = batch([{ patch: { kind: 'note', title: 'A' }, id: 'a', op: 'update_node' } as Op], { batchId: 'k1', createdAt: '2026-12-02T11:00:00Z' })
    expect(await submitOps(ctx(), BOARD, again)).toEqual({ version: 1, duplicate: true })
  })

  it('a stale batch with a structural error is invalid_batch, not a retryable conflict', async () => {
    await submitOps(ctx(), BOARD, batch([addNode('n1')]))
    // Repro from review: wrong schemaVersion at an old baseVersion.
    const err = await rejects(submitOps(ctx(), BOARD, batch([addNode('n2')], { schemaVersion: 2, baseVersion: 0 })), 'invalid_batch')
    expect(err.toBody().retryable).toBe(false)
    // A stale batch whose ops apply but produce an invalid node is also invalid_batch.
    const emptyTitle = batch([{ op: 'update_node', id: 'a', patch: { title: '' } }], { baseVersion: 0 })
    await rejects(submitOps(ctx(), BOARD, emptyTitle), 'invalid_batch')
  })

  it('serializes validation errors as batchErrors', async () => {
    const err = await rejects(submitOps(ctx(), BOARD, batch([{ op: 'delete_node', id: 'missing' }])), 'invalid_batch')
    expect(err.toBody()).toEqual({
      kind: 'api_error',
      code: 'invalid_batch',
      message: 'batch failed validation',
      retryable: false,
      batchErrors: [expect.objectContaining({ code: 'missing_node', opIndex: 0 })],
    })
  })

  it('stores only known OpBatch fields in the op log', async () => {
    await submitOps(ctx(), BOARD, { ...batch([addNode('n1')]), sneaky: 'x', __proto__extra: 1 })
    expect(Object.keys(repo.log(BOARD)[0]).sort()).toEqual(['author', 'baseVersion', 'batchId', 'boardId', 'createdAt', 'ops', 'schemaVersion', 'state'])
  })

  it('treats a concurrent duplicate as a re-send', async () => {
    const b = batch([addNode('n1')])
    const [r1, r2] = await Promise.all([submitOps(ctx(), BOARD, b), submitOps(ctx(), BOARD, b)])
    expect([r1.duplicate, r2.duplicate].sort()).toEqual([false, true])
    expect(r1.version).toBe(1)
    expect(r2.version).toBe(1)
    expect(repo.log(BOARD)).toHaveLength(1)
  })
})
