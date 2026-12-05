import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import type { AiStreamEvent, AssistantRequest } from '../../../../src/shared/ai'
import { applyOps } from '../../../../src/shared/ops'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { createPgAiPorts } from '../../aiPorts/pgPorts'
import { createTestDb, type TestDb } from '../../db/testDb'
import { memoryStorage } from '../../files/storage'
import { createQueue } from '../../queue/queue'
import { FakeModelAdapter } from '../fakeModel'
import type { ModelAdapter, StructuredRequest } from '../model'
import type { AiPorts } from '../ports'
import { prepareAssistant, streamAssistant, toAssistantMessage } from './run'

/**
 * The demo's chat session (U11, U14) on the Postgres ports and every migration, as production stores it: UUID ids,
 * the tables' length limits, stored chunks and conversations. The model is the fake one, with a fake checker.
 */

const NOTES = [
  '# Photosynthesis',
  '',
  'Photosynthesis turns light energy into chemical energy stored in sugar, in the chloroplasts.',
  '',
  '## The Calvin cycle',
  '',
  'The Calvin cycle runs in the stroma. RuBisCO fixes CO2 onto RuBP, ATP and NADPH reduce 3-PGA to G3P,',
  'and most G3P is used to regenerate RuBP.',
].join('\n')

let t: TestDb
const storage = memoryStorage()

beforeAll(async () => {
  t = await createTestDb()
})

async function seed() {
  const owner = randomUUID()
  await t.addUser(owner, `${owner}@x.co`)
  const ws = (await t.sql.query<{ id: string }>(`select workspace_id as id from workspace_members where user_id = $1`, [owner])).rows[0].id
  const projectId = (await t.sql.query<{ id: string }>(`insert into projects (workspace_id, name, type, created_by) values ($1, 'Biology', 'study', $2) returning id`, [ws, owner])).rows[0].id
  const empty: BoardSnapshot = { clusters: [], nodes: [], edges: [] }
  const boardId = (await t.sql.query<{ id: string }>(`insert into boards (project_id, name, version, snapshot) values ($1, 'Main', 0, $2::jsonb) returning id`, [projectId, JSON.stringify(empty)])).rows[0].id
  const fileId = randomUUID()
  const bytes = new TextEncoder().encode(NOTES)
  const path = `${projectId}/${fileId}.md`
  await t.sql.query(`insert into files (id, project_id, name, mime_type, size_bytes, status, storage_path, created_by) values ($1, $2, 'photosynthesis.md', 'text/markdown', $3, 'ready', $4, $5)`, [
    fileId,
    projectId,
    bytes.byteLength,
    path,
    owner,
  ])
  await storage.put(path, bytes, 'text/markdown')
  const logged: unknown[] = []
  const ports = createPgAiPorts({ sql: t.sql, storage, queue: createQueue(t.sql), maxFileBytes: 1_000_000, keySecret: Buffer.alloc(32), logError: (_m, e) => void logged.push(e) })
  return { ports, caller: { id: owner }, boardId, fileId, logged }
}

/** The fake model with a fake checker, as the router gives a job a cheap one. */
function fakeWithChecker(): ModelAdapter {
  const main = new FakeModelAdapter()
  return { provider: null, model: 'fake', checker: new FakeModelAdapter(), generate: (r) => main.generate(r), streamJson: (r: StructuredRequest<unknown>) => main.streamJson(r) }
}

async function send(ports: AiPorts, caller: { id: string }, request: AssistantRequest, logged: unknown[]) {
  const prepared = await prepareAssistant(caller, request, ports)
  const events: AiStreamEvent[] = []
  for await (const e of streamAssistant(prepared, undefined, { ports, model: fakeWithChecker(), logError: (_m, e) => void logged.push(e) })) events.push(e)
  return { route: prepared.route.rule, events }
}

const errors = (events: AiStreamEvent[]) => events.filter((e) => e.type === 'error')

describe('the chat session on the Postgres ports (U11, U14)', () => {
  it('maps a file, explains a node with sources and a fact-check, quizzes, and keeps the history', async () => {
    const { ports, caller, boardId, fileId, logged } = await seed()

    // 1. A file on an empty board becomes a map; every node cites the file, and the map is fact-checked.
    const map = await send(ports, caller, { boardId, baseVersion: 0, message: 'make me a map', fileIds: [fileId] }, logged)
    expect(map.route).toBe('file_on_empty_board')
    expect(errors(map.events)).toEqual([])
    const done = map.events.find((e) => e.type === 'done')
    const batch = done?.type === 'done' ? done.batch : null
    const added = (batch?.ops ?? []).flatMap((op) => (op.op === 'add_node' ? [op] : []))
    expect(added.length).toBeGreaterThan(0)
    expect(added.every((op) => op.data?.sources?.some((s) => s.fileId === fileId))).toBe(true)
    expect(map.events.some((e) => e.type === 'fact_check')).toBe(true)
    const job = map.events.find((e) => e.type === 'job')
    const conversationId = job?.type === 'job' ? job.conversationId : undefined
    expect(conversationId).toBeTruthy()
    // The map stored the file's chunks, so later answers can be checked against them.
    expect((await ports.chunks.list(caller, fileId))?.chunks.length).toBeGreaterThan(0)

    // Accept, as the chat window does through the board API.
    const board = await ports.boards.get(caller, boardId)
    await t.sql.query(`update boards set snapshot = $2::jsonb, version = version + 1 where id = $1`, [boardId, JSON.stringify(applyOps(board.snapshot, batch!.ops))])
    const node = added[0]

    // 2. Explaining a selected node cites it and the file, and the answer is fact-checked against the stored chunks.
    const explain = await send(ports, caller, { boardId, baseVersion: 1, message: 'explain this', conversationId, selection: { nodeIds: [node.id], clusterIds: [] } }, logged)
    expect(explain.route).toBe('explain')
    expect(errors(explain.events)).toEqual([])
    const sources = explain.events.find((e) => e.type === 'sources')
    expect(sources?.type === 'sources' && sources.sources.some((s) => s.kind === 'file' && s.fileId === fileId)).toBe(true)
    const check = explain.events.find((e) => e.type === 'fact_check')
    expect(check?.type === 'fact_check' && check.checks.map((c) => c.verdict)).toEqual(['supported'])

    // 3. Friend quizzes in the same conversation.
    const quiz = await send(ports, caller, { boardId, baseVersion: 1, message: 'quiz me on this', conversationId, selection: { nodeIds: [node.id], clusterIds: [] } }, logged)
    expect(quiz.route).toBe('chat')
    expect(errors(quiz.events)).toEqual([])
    expect(quiz.events.some((e) => e.type === 'choices')).toBe(true)

    // 4. After a refresh, the history has every message, as the chat window shows it.
    const kept = await ports.conversations.recentMessages(caller, conversationId!, 50)
    const history = kept.map(toAssistantMessage)
    expect(history.filter((m) => m.role === 'user').map((m) => m.text)).toEqual(['make me a map', 'explain this', 'quiz me on this'])
    expect(history.filter((m) => m.role !== 'user')).toHaveLength(3)
    // The explain answer's chips and badge come back too (U14).
    const explained = history[3]
    expect(explained.sources?.some((s) => s.kind === 'file' && s.fileId === fileId)).toBe(true)
    expect(explained.check).toEqual({ verdict: 'supported' })
    expect(logged).toEqual([])
  })
})
