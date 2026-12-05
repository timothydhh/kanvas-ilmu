import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { AiJobOutcome } from '../../../src/shared/ai'
import type { BoardSnapshot, Id } from '../../../src/shared/types'
import { answerActions, keptAnswer } from './check/kept'
import { AI_TABLE_LIMITS, type AiBoard, type AiCaller, type AiJobFinish, type AiJobStatus, type AiPorts, type FileChunk, type MessageAction, type OutlineKey } from './ports'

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
  /** The project `board` is in. */
  projectId: Id
  readyFile: { id: Id; name: string; mimeType: string; pageCount: number | null; bytes: Uint8Array }
  processingFileId: Id
  ownerAnthropicKey: string
  /** Reads the stored job row back, so tests can check what `jobs` wrote. */
  readJob(jobId: Id): Promise<{ status: AiJobStatus; result: AiJobFinish | null; outcome: AiJobOutcome | null } | null>
}

// The optional progress fields depend on the caller's own rows, which the harness doesn't seed.
const boardPart = ({ id, version, snapshot }: AiBoard) => ({ id, version, snapshot })

const outcome: AiJobOutcome = { decision: 'accepted_partial', proposedNodes: 5, acceptedNodes: 3 }
const finished: AiJobFinish = { status: 'done', provider: 'anthropic', model: 'fake-1', tokensIn: 120, tokensOut: 80, costUsd: 0.001, latencyMs: 900 }
const outlineKey: OutlineKey = { fileHash: 'a'.repeat(64), promptVersion: 'outline-v1+pdfjs-4', model: 'fake-1' }

/** The C-4 contract tests. Track B runs the same suite against its PGlite implementation (B0.10). */
export function describePortsContract(name: string, setup: () => Promise<PortsHarness>) {
  describe(`C-4 ports contract: ${name}`, () => {
    describe('boards', () => {
      it('returns the latest board to its owner', async () => {
        const h = await setup()
        expect(boardPart(await h.ports.boards.get(h.owner, h.board.id))).toEqual(h.board)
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
        expect(boardPart(await h.ports.boards.get(h.owner, h.board.id))).toEqual(h.board)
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
      it("starts a conversation on a board, in the board's project", async () => {
        const h = await setup()
        const c = await h.ports.conversations.create(h.owner, { boardId: h.board.id, title: 'Exam prep' })
        expect(c).toMatchObject({ projectId: h.projectId, boardId: h.board.id, title: 'Exam prep', summary: null })
        expect(await h.ports.conversations.get(h.owner, c.id)).toEqual(c)
      })

      it('starts a conversation in a project with no board, for anyone who can read the project', async () => {
        const h = await setup()
        const c = await h.ports.conversations.create(h.viewer, { projectId: h.projectId })
        expect(c).toMatchObject({ projectId: h.projectId, boardId: null, title: null })
        expect(await h.ports.conversations.get(h.viewer, c.id)).toEqual(c)
        await expect(h.ports.conversations.create(h.stranger, { projectId: h.projectId })).rejects.toMatchObject({ code: 'not_found' })
        await expect(h.ports.conversations.create(h.owner, { projectId: randomUUID() })).rejects.toMatchObject({ code: 'not_found' })
      })

      it('keeps messages in append order and returns the latest ones oldest first', async () => {
        const h = await setup()
        const c = await h.ports.conversations.create(h.owner, { boardId: h.board.id })
        // Friend sends short bubbles back to back, so several can share a timestamp.
        const texts = ['one', 'two', 'three', 'four', 'five']
        for (const text of texts) {
          await h.ports.conversations.appendMessage(h.owner, c.id, { role: text === 'one' ? 'user' : 'friend', text })
        }
        expect((await h.ports.conversations.recentMessages(h.owner, c.id, 10)).map((m) => m.text)).toEqual(texts)
        const recent = await h.ports.conversations.recentMessages(h.owner, c.id, 2)
        expect(recent.map((m) => [m.role, m.text])).toEqual([['friend', 'four'], ['friend', 'five']])
        expect(recent[0]).toMatchObject({ conversationId: c.id, actions: [], batchId: null })
      })

      it('stores the message id the engine minted, once', async () => {
        const h = await setup()
        const c = await h.ports.conversations.create(h.owner, { boardId: h.board.id })
        const id = randomUUID()
        expect((await h.ports.conversations.appendMessage(h.owner, c.id, { id, role: 'friend', text: 'Start with limits.' })).id).toBe(id)
        expect((await h.ports.conversations.recentMessages(h.owner, c.id, 1))[0].id).toBe(id)
        await expect(h.ports.conversations.appendMessage(h.owner, c.id, { id, role: 'friend', text: 'again' })).rejects.toMatchObject({ code: 'conflict' })
        await expect(h.ports.conversations.appendMessage(h.owner, c.id, { id: 'm-1', role: 'friend', text: 'hi' })).rejects.toMatchObject({ code: 'invalid_input' })
      })

      it("stores Friend's actions and chips with the message and its proposal", async () => {
        const h = await setup()
        const c = await h.ports.conversations.create(h.owner, { boardId: h.board.id })
        const actions: MessageAction[] = [
          { kind: 'focus', target: { nodeId: 'n1' } },
          { kind: 'choices', options: [{ id: 'beginner', label: 'Beginner' }, { id: 'python', label: 'Some Python' }], multi: true },
        ]
        await h.ports.conversations.appendMessage(h.owner, c.id, { role: 'friend', text: 'Where are you starting from?', actions, batchId: 'batch-1' })
        expect((await h.ports.conversations.recentMessages(h.owner, c.id, 1))[0]).toMatchObject({ actions, batchId: 'batch-1' })
      })

      it("stores an answer's sources and fact-check with it, as they were sent (U14, handoff #205)", async () => {
        const h = await setup()
        const c = await h.ports.conversations.create(h.owner, { boardId: h.board.id })
        const actions = answerActions(
          [{ kind: 'node', nodeId: 'n1' }, { kind: 'file', fileId: 'f-1', page: 2, quote: 'Fixes CO2.' }, { kind: 'web', url: 'https://en.wikipedia.org/wiki/Calvin_cycle', title: 'Calvin cycle' }],
          { target: { messageId: 'm-1' }, verdict: 'partly', note: 'Part of this answer goes beyond your material.' },
        )
        const m = await h.ports.conversations.appendMessage(h.owner, c.id, { role: 'friend', text: 'The Calvin cycle fixes CO2.', actions })
        const [kept] = await h.ports.conversations.recentMessages(h.owner, c.id, 1)
        expect(kept.actions).toEqual(actions)
        expect(keptAnswer(kept)).toEqual(keptAnswer(m))
        expect(keptAnswer(kept)).toEqual({
          sources: [{ kind: 'node', nodeId: 'n1' }, { kind: 'file', fileId: 'f-1', page: 2, quote: 'Fixes CO2.' }, { kind: 'web', url: 'https://en.wikipedia.org/wiki/Calvin_cycle', title: 'Calvin cycle' }],
          check: { verdict: 'partly', note: 'Part of this answer goes beyond your material.' },
        })
      })

      it('adds a check to a stored answer later, only for the user whose conversation it is (U14, #205)', async () => {
        const h = await setup()
        const add = h.ports.conversations.addActions!
        const c = await h.ports.conversations.create(h.owner, { boardId: h.board.id })
        const sources = answerActions([{ kind: 'node', nodeId: 'n1' }], undefined)
        const m = await h.ports.conversations.appendMessage(h.owner, c.id, { role: 'friend', text: 'The Calvin cycle fixes CO2.', actions: sources })
        const check = answerActions(undefined, { target: { messageId: m.id }, verdict: 'supported' })
        expect((await add(h.owner, m.id, check)).actions).toEqual([...sources, ...check])
        expect(keptAnswer((await h.ports.conversations.recentMessages(h.owner, c.id, 1))[0])).toEqual({ sources: [{ kind: 'node', nodeId: 'n1' }], check: { verdict: 'supported' } })
        for (const who of [h.viewer, h.stranger]) await expect(add(who, m.id, check)).rejects.toMatchObject({ code: 'not_found' })
        await expect(add(h.owner, '00000000-0000-4000-8000-000000000000', check)).rejects.toMatchObject({ code: 'not_found' })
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

      it('accepts text up to the table limits and rejects anything longer', async () => {
        const h = await setup()
        const { messageText, conversationTitle, conversationSummary } = AI_TABLE_LIMITS
        const tooLongTitle = { boardId: h.board.id, title: 'x'.repeat(conversationTitle + 1) }
        await expect(h.ports.conversations.create(h.owner, tooLongTitle)).rejects.toMatchObject({ code: 'invalid_input' })
        const c = await h.ports.conversations.create(h.owner, { boardId: h.board.id, title: 'x'.repeat(conversationTitle) })

        await h.ports.conversations.appendMessage(h.owner, c.id, { role: 'user', text: 'x'.repeat(messageText) })
        // Postgres counts characters, not UTF-16 units: twice the limit in `.length`, and it still fits.
        await h.ports.conversations.appendMessage(h.owner, c.id, { role: 'user', text: '\u{1F600}'.repeat(messageText) })
        const tooLongText = { role: 'user' as const, text: 'x'.repeat(messageText + 1) }
        await expect(h.ports.conversations.appendMessage(h.owner, c.id, tooLongText)).rejects.toMatchObject({ code: 'invalid_input' })
        expect(await h.ports.conversations.recentMessages(h.owner, c.id, 10)).toHaveLength(2)

        await h.ports.conversations.setSummary(h.owner, c.id, 'x'.repeat(conversationSummary))
        await expect(h.ports.conversations.setSummary(h.owner, c.id, 'x'.repeat(conversationSummary + 1))).rejects.toMatchObject({ code: 'invalid_input' })
        expect((await h.ports.conversations.get(h.owner, c.id)).summary).toHaveLength(conversationSummary)
      })
    })

    describe('chunks', () => {
      const v1 = 'pdfjs-4.0+chunk-1'
      const chunks: FileChunk[] = [
        { index: 0, page: 1, text: 'Limits describe what a function approaches.' },
        { index: 1, page: 1, text: 'Epsilon-delta makes that precise.' },
        { index: 2, page: 2, text: 'Continuity: the limit equals the value.' },
      ]

      it('has nothing for a file until chunks are stored, then returns them in index order', async () => {
        const h = await setup()
        expect(await h.ports.chunks.list(h.owner, h.readyFile.id)).toBeNull()
        await h.ports.chunks.replace(h.owner, h.readyFile.id, v1, [chunks[2], chunks[0], chunks[1]])
        expect(await h.ports.chunks.list(h.owner, h.readyFile.id)).toEqual({ extractorVersion: v1, chunks })
      })

      it('replaces every chunk of the file, so a second run leaves one copy', async () => {
        const h = await setup()
        await h.ports.chunks.replace(h.owner, h.readyFile.id, v1, chunks)
        await h.ports.chunks.replace(h.owner, h.readyFile.id, v1, chunks)
        expect((await h.ports.chunks.list(h.owner, h.readyFile.id))?.chunks).toEqual(chunks)
        const shorter = [{ index: 0, page: null, text: 'Re-extracted.' }]
        await h.ports.chunks.replace(h.owner, h.readyFile.id, 'pdfjs-5.0+chunk-1', shorter)
        expect(await h.ports.chunks.list(h.owner, h.readyFile.id)).toEqual({ extractorVersion: 'pdfjs-5.0+chunk-1', chunks: shorter })
        // A file with no text still records that it was extracted, and with what.
        await h.ports.chunks.replace(h.owner, h.readyFile.id, v1, [])
        expect(await h.ports.chunks.list(h.owner, h.readyFile.id)).toEqual({ extractorVersion: v1, chunks: [] })
      })

      it('keeps chunks per file', async () => {
        const h = await setup()
        await h.ports.chunks.replace(h.owner, h.readyFile.id, v1, chunks)
        await h.ports.chunks.replace(h.owner, h.processingFileId, v1, [chunks[0]])
        expect((await h.ports.chunks.list(h.owner, h.readyFile.id))?.chunks).toEqual(chunks)
        expect((await h.ports.chunks.list(h.owner, h.processingFileId))?.chunks).toEqual([chunks[0]])
      })

      it('hides the chunks of files the caller cannot read, the same way as missing files', async () => {
        const h = await setup()
        await h.ports.chunks.replace(h.owner, h.readyFile.id, v1, chunks)
        await expect(h.ports.chunks.list(h.stranger, h.readyFile.id)).rejects.toMatchObject({ code: 'not_found' })
        await expect(h.ports.chunks.replace(h.stranger, h.readyFile.id, v1, [])).rejects.toMatchObject({ code: 'not_found' })
        await expect(h.ports.chunks.list(h.owner, randomUUID())).rejects.toMatchObject({ code: 'not_found' })
        await expect(h.ports.chunks.replace(h.owner, 'no-such-file', v1, chunks)).rejects.toMatchObject({ code: 'not_found' })
        expect((await h.ports.chunks.list(h.owner, h.readyFile.id))?.chunks).toEqual(chunks)
      })

      it('rejects what the table would, and keeps the chunks that were there', async () => {
        const h = await setup()
        await h.ports.chunks.replace(h.owner, h.readyFile.id, v1, chunks)
        const { chunkText, extractorVersion } = AI_TABLE_LIMITS
        const bad: [string, FileChunk[]][] = [
          ['a repeated index', [chunks[0], { ...chunks[1], index: 0 }]],
          ['a negative index', [{ ...chunks[0], index: -1 }]],
          ['a fractional index', [{ ...chunks[0], index: 0.5 }]],
          ['page 0', [{ ...chunks[0], page: 0 }]],
          ['a fractional page', [{ ...chunks[0], page: 1.5 }]],
          ['text too long', [{ ...chunks[0], text: 'x'.repeat(chunkText + 1) }]],
          ['a NUL character', [{ ...chunks[0], text: 'a\u0000b' }]],
          ['an unpaired surrogate', [{ ...chunks[0], text: 'a\uD83Db' }]],
        ]
        for (const [why, input] of bad) {
          await expect(h.ports.chunks.replace(h.owner, h.readyFile.id, 'v2', input), why).rejects.toMatchObject({ code: 'invalid_input' })
        }
        for (const version of ['', 'v'.repeat(extractorVersion + 1)]) {
          await expect(h.ports.chunks.replace(h.owner, h.readyFile.id, version, [])).rejects.toMatchObject({ code: 'invalid_input' })
        }
        expect(await h.ports.chunks.list(h.owner, h.readyFile.id)).toEqual({ extractorVersion: v1, chunks })
      })

      it('accepts text up to the limit, counted in characters', async () => {
        const h = await setup()
        const { chunkText } = AI_TABLE_LIMITS
        const atLimit = [
          { index: 0, page: 1, text: 'x'.repeat(chunkText) },
          // Twice the limit in `.length`, and it still fits.
          { index: 1, page: 1, text: '\u{1F600}'.repeat(chunkText) },
        ]
        await h.ports.chunks.replace(h.owner, h.readyFile.id, 'v'.repeat(AI_TABLE_LIMITS.extractorVersion), atLimit)
        expect((await h.ports.chunks.list(h.owner, h.readyFile.id))?.chunks).toEqual(atLimit)
      })

      it('returns copies, and keeps none of the caller\'s array', async () => {
        const h = await setup()
        const input = structuredClone(chunks)
        await h.ports.chunks.replace(h.owner, h.readyFile.id, v1, input)
        input[0].text = 'changed after the call'
        const first = await h.ports.chunks.list(h.owner, h.readyFile.id)
        first!.chunks[1].text = 'changed by the reader'
        expect((await h.ports.chunks.list(h.owner, h.readyFile.id))?.chunks).toEqual(chunks)
      })
    })

    describe('outline cache', () => {
      it('misses until put, then hits on the same file hash, prompt version and model only', async () => {
        const h = await setup()
        const outline = { clusters: [{ title: 'Limits', nodes: ['Epsilon-delta'] }] }
        expect(await h.ports.outlineCache.get(outlineKey)).toBeNull()
        await h.ports.outlineCache.put(outlineKey, outline)
        expect(await h.ports.outlineCache.get(outlineKey)).toEqual(outline)
        expect(await h.ports.outlineCache.get({ ...outlineKey, fileHash: 'b'.repeat(64) })).toBeNull()
        expect(await h.ports.outlineCache.get({ ...outlineKey, promptVersion: 'outline-v2+pdfjs-4' })).toBeNull()
        expect(await h.ports.outlineCache.get({ ...outlineKey, model: 'fake-2' })).toBeNull()
      })

      it('keeps the first outline when the same key is put twice', async () => {
        const h = await setup()
        await h.ports.outlineCache.put(outlineKey, { version: 1 })
        await h.ports.outlineCache.put(outlineKey, { version: 2 })
        expect(await h.ports.outlineCache.get(outlineKey)).toEqual({ version: 1 })
      })

      it('rejects a file hash the table would', async () => {
        const h = await setup()
        const { fileHashMin, fileHashMax } = AI_TABLE_LIMITS
        for (const fileHash of ['a'.repeat(fileHashMin - 1), 'a'.repeat(fileHashMax + 1)]) {
          await expect(h.ports.outlineCache.put({ ...outlineKey, fileHash }, {})).rejects.toMatchObject({ code: 'invalid_input' })
        }
        await h.ports.outlineCache.put({ ...outlineKey, fileHash: 'a'.repeat(fileHashMin) }, {})
        expect(await h.ports.outlineCache.get({ ...outlineKey, fileHash: 'a'.repeat(fileHashMin) })).toEqual({})
      })
    })
  })
}
