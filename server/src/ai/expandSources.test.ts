import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import type { AiStreamEvent } from '../../../src/shared/ai'
import { checkBatch, OP_SCHEMA_VERSION, type Op } from '../../../src/shared/ops'
import type { BoardSnapshot, GraphNode } from '../../../src/shared/types'
import { CHECK_LABEL, ExpandDraftSchema, ExpandMaterialDraftSchema, placeExpandDraft, type ExpandDraft } from './draft'
import { MIME } from './extract/testFiles'
import { FakeModelAdapter, PLANTED_ERROR } from './fakeModel'
import { MemoryAiPorts } from './memoryPorts'
import type { ModelResult, StructuredRequest } from './model'
import { EXPAND_MATERIAL_RULES, EXPAND_SYSTEM, expandSystem } from './prompts'
import { createAiRoutes, type AiEnv } from './routes'
import { CheckNotes } from './stream/checks'

// C2.5 for expand: with passages from the student's material, the material stays primary and a point it may get
// wrong becomes a check note instead of a correction.

const OWNER = { id: 'u-owner' }
const node = (id: string, title: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, clusterId: 'c1', kind: 'concept', title, x: 0, y: 0, ...extra })
const board = (...nodes: GraphNode[]): BoardSnapshot => ({ clusters: [{ id: 'c1', name: 'Chemistry', theme: 'emerald', x: 0, y: 0, w: 800, h: 600 }], nodes, edges: [] })
/** The fake model, keeping each request whole so a test can see the system prompt and schema it was sent. */
class RecordingModel extends FakeModelAdapter {
  readonly requests: StructuredRequest<unknown>[] = []
  override async generate<T>(request: StructuredRequest<T>): Promise<ModelResult<T>> {
    this.requests.push(request as StructuredRequest<unknown>)
    return super.generate(request)
  }
}

const check = { case: 'likely_error' as const, says: PLANTED_ERROR.says, alternative: PLANTED_ERROR.alternative, reference: PLANTED_ERROR.reference }

describe('expandSystem', () => {
  it('adds the material rules only when source passages were sent', () => {
    expect(expandSystem(false)).toBe(EXPAND_SYSTEM)
    expect(EXPAND_SYSTEM).not.toContain('general')
    expect(expandSystem(true)).toBe(`${EXPAND_SYSTEM} ${EXPAND_MATERIAL_RULES}`)
    expect(EXPAND_MATERIAL_RULES).toContain('Never correct the material silently')
    expect(EXPAND_MATERIAL_RULES).toContain('`expanded`')
  })
})

describe('placeExpandDraft with material', () => {
  const target = node('n1', 'Boiling point', { x: 100, y: 100 })
  const snapshot = board(target)
  function place(draft: ExpandDraft, origin: { by: 'ai' | 'friend'; material: boolean } = { by: 'ai', material: true }) {
    let n = 0
    const newId = (prefix: string) => `${prefix}-${++n}`
    const warnings: string[] = []
    const notes = new CheckNotes({ newId, room: () => true })
    const ops = placeExpandDraft(draft, target, 'deeper', newId, { snapshot, warnings, origin, notes })
    return { ops, warnings: [...warnings, ...notes.finish()] }
  }
  const batch = (ops: Op[]) => ({ batchId: 'b', schemaVersion: OP_SCHEMA_VERSION, boardId: 'b1', author: { type: 'ai' as const, id: 'j' }, ops, state: 'proposed' as const, baseVersion: 1, createdAt: '2026-12-05T00:00:00Z' })

  it('grounds the nodes from the passages, not the general ones, and turns a check into a linked note', () => {
    const { ops, warnings } = place({ nodes: [{ key: 'a', title: 'Vapour pressure' }, { key: 'b', title: 'Altitude', general: true }], checks: [{ node: 'expanded', ...check }] })
    const nodes = ops.filter((o) => o.op === 'add_node')
    expect(nodes.map((o) => [o.title, o.kind, o.data?.origin])).toEqual([
      ['Vapour pressure', 'concept', { by: 'ai', grounded: true }],
      ['Altitude', 'concept', { by: 'ai', grounded: false }],
      ['Check: Boiling point', 'note', { by: 'ai', grounded: false }],
    ])
    const note = nodes[2]
    expect(note.data?.content).toContain(`The material says: ${PLANTED_ERROR.says}`)
    expect(note.data?.content).toContain(`Another view: ${PLANTED_ERROR.alternative}`)
    expect(ops).toContainEqual({ op: 'add_edge', id: expect.any(String), from: note.id, to: 'n1', label: 'custom', customLabel: CHECK_LABEL })
    expect(warnings).toEqual(['Found a point where the material may be wrong or disputed: see the note "Check: Boiling point". The map keeps the material\'s version.'])
    expect(checkBatch(snapshot, batch(ops)).ok).toBe(true)
  })

  it('can point a check at a new node, and leaves out one that names no node', () => {
    const onNew = place({ nodes: [{ key: 'a', title: 'Vapour pressure' }], checks: [{ node: 'a', ...check }] })
    expect(onNew.ops).toContainEqual(expect.objectContaining({ op: 'add_edge', label: 'custom', to: onNew.ops[0].op === 'add_node' ? onNew.ops[0].id : '' }))
    const lost = place({ nodes: [{ key: 'a', title: 'Vapour pressure' }], checks: [{ node: 'zz', ...check }] })
    expect(lost.ops.some((o) => o.op === 'add_node' && o.kind === 'note')).toBe(false)
    expect(lost.warnings).toEqual(['Left out 1 check that pointed at no node.'])
  })

  it('grounds nothing without material, and leaves checks out when no notes are asked for', () => {
    const { ops } = place({ nodes: [{ key: 'a', title: 'Vapour pressure' }] }, { by: 'friend', material: false })
    expect(ops[0]).toMatchObject({ op: 'add_node', data: { origin: { by: 'friend', grounded: false } } })
    const plain = placeExpandDraft({ nodes: [{ key: 'a', title: 'Vapour pressure' }], checks: [{ node: 'expanded', ...check }] }, target, 'deeper', (p) => `${p}-1`)
    expect(plain.map((o) => o.op)).toEqual(['add_node', 'add_edge'])
    expect(plain[0]).not.toHaveProperty('data')
  })
})

describe('POST /ai/jobs: expand_node with passages from the student material', () => {
  async function setup(chunkText: string | null) {
    const ports = new MemoryAiPorts()
    ports.addFile({ id: 'f1', name: 'notes.pdf', mimeType: MIME.pdf, bytes: new Uint8Array([1]), readers: [OWNER.id] })
    if (chunkText) await ports.chunks.replace(OWNER, 'f1', 'extract-1', [{ index: 0, page: 2, text: chunkText }])
    ports.addBoard('b1', { snapshot: board(node('n1', 'Boiling point', { sources: [{ fileId: 'f1', page: 2 }] })), version: 1, members: { [OWNER.id]: 'owner' } })
    const model = new RecordingModel()
    let n = 0
    const app = new Hono<AiEnv>()
    app.use('*', async (c, next) => {
      c.set('user', OWNER)
      await next()
    })
    app.route('/ai', createAiRoutes(ports, { model, newId: (prefix) => `${prefix}-${++n}`, now: () => new Date('2026-12-05T08:00:00Z'), logError: () => {} }))
    const res = await app.request('/ai/jobs', { method: 'POST', body: JSON.stringify({ kind: 'expand_node', boardId: 'b1', baseVersion: 1, nodeId: 'n1', mode: 'deeper' }), headers: { 'Content-Type': 'application/json' } })
    expect(res.status).toBe(200)
    const events = (await res.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as AiStreamEvent)
    const done = events[events.length - 1]
    if (done.type !== 'done' || !done.batch) throw new Error('expected a proposal')
    return { model, events, batch: done.batch, snapshot: (await ports.boards.get(OWNER, 'b1')).snapshot }
  }

  it('keeps the material and adds a check note when a passage states something wrong', async () => {
    const { model, events, batch, snapshot } = await setup(`At sea level: ${PLANTED_ERROR.says}`)
    expect(model.requests[0].system).toBe(expandSystem(true))
    expect(model.requests[0].schema).toBe(ExpandMaterialDraftSchema)
    const nodes = batch.ops.filter((o) => o.op === 'add_node')
    expect(nodes.map((o) => [o.kind, o.title, o.data?.origin])).toEqual([
      ['concept', 'Detail: Boiling point', { by: 'ai', grounded: true }],
      ['concept', 'Why Boiling point matters', { by: 'ai', grounded: true }],
      ['note', 'Check: Boiling point', { by: 'ai', grounded: false }],
    ])
    expect(batch.ops).toContainEqual(expect.objectContaining({ op: 'add_edge', from: nodes[2].id, to: 'n1', label: 'custom', customLabel: CHECK_LABEL }))
    expect(events.filter((e) => e.type === 'warning').map((e) => e.message)).toContainEqual(expect.stringContaining('Found a point where the material may be wrong'))
    expect(checkBatch(snapshot, batch).ok).toBe(true)
  })

  it('adds no check when the passages are right', async () => {
    const { batch } = await setup('At sea level, pure water boils at 100 degrees Celsius.')
    expect(batch.ops.filter((o) => o.op === 'add_node').map((o) => o.kind)).toEqual(['concept', 'concept'])
  })

  it('works as before without passages: the plain prompt and schema, and nothing grounded', async () => {
    const { model, batch } = await setup(null)
    expect(model.requests[0].system).toBe(EXPAND_SYSTEM)
    expect(model.requests[0].schema).toBe(ExpandDraftSchema)
    expect(batch.ops.filter((o) => o.op === 'add_node').map((o) => o.data?.origin)).toEqual([
      { by: 'ai', grounded: false },
      { by: 'ai', grounded: false },
    ])
  })
})
