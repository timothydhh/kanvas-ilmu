import { describe, expect, it } from 'vitest'
import type { AiJobOutcome } from '../../../src/shared/ai'
import type { BoardSnapshot, Id } from '../../../src/shared/types'
import type { AiCaller, AiJobFinish, AiJobStatus, AiPorts } from './ports'

/**
 * What a C-4 implementation must already hold before the contract tests run.
 * Each implementation seeds its own storage (memory, PGlite) and reports the ids here.
 */
export interface PortsHarness {
  ports: AiPorts
  /** Owns `board`, can read `readyFile` and `processingFile`, and has an `anthropic` key. */
  owner: AiCaller
  /** A viewer on `board`. */
  viewer: AiCaller
  /** No access to anything. */
  stranger: AiCaller
  board: { id: Id; version: number; snapshot: BoardSnapshot }
  readyFile: { id: Id; name: string; mimeType: string; pageCount: number | null; bytes: Uint8Array }
  processingFileId: Id
  ownerAnthropicKey: string
  /** Reads the stored job row back, so tests can check what `jobs` wrote. */
  readJob(jobId: Id): Promise<{ status: AiJobStatus; result: AiJobFinish | null; outcome: AiJobOutcome | null } | null>
}

const outcome: AiJobOutcome = { decision: 'accepted_partial', proposedNodes: 5, acceptedNodes: 3 }
const finished: AiJobFinish = { status: 'done', provider: 'anthropic', model: 'fake-1', tokensIn: 120, tokensOut: 80, costUsd: 0.001, latencyMs: 900 }

/** The C-4 contract tests. Track B runs the same suite against its PGlite implementation (B0.10). */
export function describePortsContract(name: string, setup: () => Promise<PortsHarness>) {
  describe(`C-4 ports contract: ${name}`, () => {
    describe('boards', () => {
      it('returns the latest board to its owner', async () => {
        const h = await setup()
        expect(await h.ports.boards.get(h.owner, h.board.id)).toEqual(h.board)
      })

      it('lets a viewer read but not run a job that proposes changes', async () => {
        const h = await setup()
        expect((await h.ports.boards.get(h.viewer, h.board.id, { access: 'read' })).version).toBe(h.board.version)
        await expect(h.ports.boards.get(h.viewer, h.board.id)).rejects.toMatchObject({ code: 'forbidden' })
      })

      it('hides boards the caller cannot see, the same way as missing ones', async () => {
        const h = await setup()
        await expect(h.ports.boards.get(h.stranger, h.board.id, { access: 'read' })).rejects.toMatchObject({ code: 'not_found' })
        await expect(h.ports.boards.get(h.owner, 'no-such-board')).rejects.toMatchObject({ code: 'not_found' })
      })

      it('returns a copy', async () => {
        const h = await setup()
        const first = await h.ports.boards.get(h.owner, h.board.id)
        first.snapshot.nodes.length = 0
        expect(await h.ports.boards.get(h.owner, h.board.id)).toEqual(h.board)
      })
    })

    describe('files', () => {
      it('returns a ready file with its bytes', async () => {
        const h = await setup()
        const f = await h.ports.files.get(h.owner, h.readyFile.id)
        expect(f).toMatchObject({ id: h.readyFile.id, name: h.readyFile.name, mimeType: h.readyFile.mimeType, pageCount: h.readyFile.pageCount })
        expect(f.sizeBytes).toBe(h.readyFile.bytes.byteLength)
        expect([...f.bytes]).toEqual([...h.readyFile.bytes])
      })

      it('says a file that is still processing is not ready yet, as a retryable conflict', async () => {
        const h = await setup()
        await expect(h.ports.files.get(h.owner, h.processingFileId)).rejects.toMatchObject({ code: 'conflict' })
      })

      it('hides files the caller cannot read', async () => {
        const h = await setup()
        await expect(h.ports.files.get(h.stranger, h.readyFile.id)).rejects.toMatchObject({ code: 'not_found' })
      })
    })

    describe('jobs', () => {
      it('records a job from start to finish', async () => {
        const h = await setup()
        const { id } = await h.ports.jobs.start(h.owner, { kind: 'generate_map', boardId: h.board.id, inputRef: { kind: 'topic' } })
        expect((await h.readJob(id))?.status).toBe('running')
        await h.ports.jobs.finish(id, finished)
        expect(await h.readJob(id)).toMatchObject({ status: 'done', result: finished, outcome: null })
      })

      it('finishes a job only once', async () => {
        const h = await setup()
        const { id } = await h.ports.jobs.start(h.owner, { kind: 'expand_node', boardId: h.board.id })
        await h.ports.jobs.finish(id, { status: 'error', latencyMs: 10, errorCode: 'provider_error' })
        await expect(h.ports.jobs.finish(id, finished)).rejects.toMatchObject({ code: 'conflict' })
        await expect(h.ports.jobs.finish('no-such-job', finished)).rejects.toMatchObject({ code: 'not_found' })
      })

      it('records the outcome of a finished job for its own user only', async () => {
        const h = await setup()
        const { id } = await h.ports.jobs.start(h.owner, { kind: 'generate_map', boardId: h.board.id })
        await expect(h.ports.jobs.recordOutcome(h.owner, id, outcome)).rejects.toMatchObject({ code: 'conflict' })
        await h.ports.jobs.finish(id, finished)
        await expect(h.ports.jobs.recordOutcome(h.stranger, id, outcome)).rejects.toMatchObject({ code: 'not_found' })
        await h.ports.jobs.recordOutcome(h.owner, id, outcome)
        expect((await h.readJob(id))?.outcome).toEqual(outcome)
      })
    })

    describe('queue', () => {
      it('gives each task an id and folds a queued duplicate by kind and dedupeKey', async () => {
        const h = await setup()
        const key = h.readyFile.id
        const a = await h.ports.queue.enqueue(h.owner, { kind: 'extract_file', payload: { fileId: key }, dedupeKey: key })
        const again = await h.ports.queue.enqueue(h.owner, { kind: 'extract_file', payload: { fileId: key }, dedupeKey: key })
        const otherKind = await h.ports.queue.enqueue(h.owner, { kind: 'summarize_conversation', payload: {}, dedupeKey: key })
        const noKey = await h.ports.queue.enqueue(h.owner, { kind: 'extract_file', payload: { fileId: key } })
        expect(again.id).toBe(a.id)
        expect(new Set([a.id, otherKind.id, noKey.id]).size).toBe(3)
      })
    })

    describe('keys', () => {
      it("returns the caller's own key, or null to use the platform key", async () => {
        const h = await setup()
        expect(await h.ports.keys.providerKey(h.owner, 'anthropic')).toBe(h.ownerAnthropicKey)
        expect(await h.ports.keys.providerKey(h.owner, 'openai')).toBeNull()
        expect(await h.ports.keys.providerKey(h.stranger, 'anthropic')).toBeNull()
      })
    })

    describe('conversations', () => {
      it('keeps messages in order and returns the latest ones oldest first', async () => {
        const h = await setup()
        const c = await h.ports.conversations.create(h.owner, { boardId: h.board.id, title: 'Exam prep' })
        expect(c).toMatchObject({ boardId: h.board.id, title: 'Exam prep', summary: null })
        for (const text of ['one', 'two', 'three']) {
          await h.ports.conversations.appendMessage(h.owner, c.id, { role: text === 'two' ? 'friend' : 'user', text })
        }
        const recent = await h.ports.conversations.recentMessages(h.owner, c.id, 2)
        expect(recent.map((m) => [m.role, m.text])).toEqual([['friend', 'two'], ['user', 'three']])
        expect(recent[0]).toMatchObject({ conversationId: c.id, actions: [], batchId: null })
      })

      it('stores the rolling summary', async () => {
        const h = await setup()
        const c = await h.ports.conversations.create(h.owner, { boardId: h.board.id })
        await h.ports.conversations.setSummary(h.owner, c.id, 'Goal: pass calculus by June.')
        expect((await h.ports.conversations.get(h.owner, c.id)).summary).toBe('Goal: pass calculus by June.')
      })

      it('keeps conversations private to their user', async () => {
        const h = await setup()
        const c = await h.ports.conversations.create(h.owner, { boardId: h.board.id })
        await expect(h.ports.conversations.get(h.stranger, c.id)).rejects.toMatchObject({ code: 'not_found' })
        await expect(h.ports.conversations.appendMessage(h.viewer, c.id, { role: 'user', text: 'hi' })).rejects.toMatchObject({ code: 'not_found' })
        await expect(h.ports.conversations.create(h.stranger, { boardId: h.board.id })).rejects.toMatchObject({ code: 'not_found' })
      })
    })
  })
}
