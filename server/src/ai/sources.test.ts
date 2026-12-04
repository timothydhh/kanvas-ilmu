import { describe, expect, it } from 'vitest'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import type { AiJobRequest, AiStreamEvent } from '../../../src/shared/ai'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { checkBatch, OP_SCHEMA_VERSION, type Op, type OpBatch } from '../../../src/shared/ops'
import { MAX_DRAFT_NODES } from './draft'
import { makePdf, MIME } from './extract/testFiles'
import { defaultScript, FakeModelAdapter, PLANTED_ERROR, type FakeScript } from './fakeModel'
import { MemoryAiPorts } from './memoryPorts'
import type { ModelAdapter } from './model'
import { MATERIAL_RULES, OUTLINE_SYSTEM, outlineSystem } from './prompts'
import { prepareJob, streamJob } from './runJob'
import { BoxMapSchema, MAX_CHECKS } from './stream/boxes'
import { CHECK_LABEL } from './stream/checks'

// C2.5: the student's material is the primary reference (LX25), file citations say what they are (LX26), and
// where the model disagrees with the material it adds a note for the student to decide on, never a silent fix (LX27).

const OWNER = 'u-owner'
// The planted error is on page 2, so its check cites page 2.
const PDF = makePdf([['Phase changes', 'Ice melts at 0 degrees Celsius.'], [PLANTED_ERROR.says]])

type AddNode = Extract<Op, { op: 'add_node' }>
type AddEdge = Extract<Op, { op: 'add_edge' }>
type MapInput = Extract<AiJobRequest, { kind: 'generate_map' }>['input']

const proposal = (ops: Op[]): OpBatch => ({
  batchId: 'b',
  schemaVersion: OP_SCHEMA_VERSION,
  boardId: 'b1',
  author: { type: 'ai', id: 'j' },
  ops,
  state: 'proposed',
  baseVersion: 2,
  createdAt: '2026-12-03T00:00:00Z',
})

function boardPorts() {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: sampleBoard, version: 2, members: { [OWNER]: 'owner' } })
  ports.addFile({ id: 'f-pdf', name: 'water.pdf', mimeType: MIME.pdf, bytes: PDF, readers: [OWNER] })
  return ports
}

const mapJob = (input: MapInput): AiJobRequest => ({ kind: 'generate_map', boardId: 'b1', baseVersion: 2, input })

/** Runs a job to its end, checking the proposal after every ops event, and sorts what it proposed. */
async function run(model: ModelAdapter, request: AiJobRequest, ports = boardPorts()) {
  let n = 0
  const job = await prepareJob({ id: OWNER }, request, ports)
  const evs: AiStreamEvent[] = []
  const sent: Op[] = []
  for await (const e of streamJob(job, undefined, { ports, model, newId: (p) => `${p}-${++n}`, chunkSize: 100, logError: () => {} })) {
    evs.push(e)
    if (e.type !== 'ops') continue
    sent.push(...e.ops)
    expect(checkBatch(sampleBoard, proposal(sent)).errors).toEqual([])
  }
  const end = evs[evs.length - 1]
  if (end.type !== 'done' || !end.batch) throw new Error(`stream ended with ${JSON.stringify(end)}`)
  expect(checkBatch(sampleBoard, end.batch).ok).toBe(true)
  const added = end.batch.ops.filter((o): o is AddNode => o.op === 'add_node')
  return {
    batch: end.batch,
    concepts: added.filter((o) => o.kind === 'concept'),
    notes: added.filter((o) => o.kind === 'note'),
    checkEdges: end.batch.ops.filter((o): o is AddEdge => o.op === 'add_edge' && o.customLabel === CHECK_LABEL),
    warnings: evs.flatMap((e) => (e.type === 'warning' ? [e.message] : [])),
  }
}

const scripted = (map: unknown) => new FakeModelAdapter({ script: (() => map) as FakeScript })
const node = (key: string, extra: Record<string, unknown> = {}) => ({ key, title: `Idea ${key}`, ...extra })
const check = (nodeKey: string, extra: Record<string, unknown> = {}) => ({ node: nodeKey, case: 'likely_error', says: `The material on ${nodeKey}.`, alternative: `Another view on ${nodeKey}.`, ...extra })

describe('outline prompt (C2.5)', () => {
  it('keeps file and pasted material primary, and gives a topic none of those rules', () => {
    expect(outlineSystem({ text: '[page 1]\nCells', pages: 'page' })).toContain(MATERIAL_RULES)
    expect(outlineSystem({ text: 'Notes from class' })).toContain(MATERIAL_RULES)
    expect(outlineSystem({ topic: 'Cells' })).toBe(OUTLINE_SYSTEM)
    expect(OUTLINE_SYSTEM).not.toContain('general')
  })

  it('says to keep the material, mark general knowledge, and how to report each kind of discrepancy', () => {
    expect(MATERIAL_RULES).toMatch(/primary reference/)
    expect(MATERIAL_RULES).toMatch(/Never correct the material silently/)
    expect(MATERIAL_RULES).toMatch(/keep the material's version on the node/)
    expect(MATERIAL_RULES).toMatch(/`general`/)
    for (const c of ['likely_error', 'interpretation', 'missing_context']) expect(MATERIAL_RULES).toContain(`\`${c}\``)
    expect(MATERIAL_RULES).toMatch(/question to the student/)
    expect(MATERIAL_RULES).toContain(`at most ${MAX_CHECKS} checks`)
    expect(outlineSystem({ text: '[slide 1]\nCells', pages: 'slide' })).toMatch(/each check the slide it is about in `page`/)
  })

  it('sends the descriptions of checks and the general mark to the provider', () => {
    const sent = JSON.stringify(betaZodOutputFormat(BoxMapSchema))
    expect(sent).toContain('missing_context: it may be right in a context the material leaves out')
    expect(sent).toContain('general knowledge you added to fill a gap')
    expect(sent).toContain('Your own source for the alternative')
  })
})

describe('node origin (LX25, Friend FR12)', () => {
  it('grounds every node of a map from a file, and marks its sources as the uploaded file', async () => {
    const { concepts } = await run(new FakeModelAdapter(), mapJob({ kind: 'file', fileId: 'f-pdf' }))
    expect(concepts).toHaveLength(5)
    for (const n of concepts) {
      expect(n.data?.origin).toEqual({ by: 'ai', grounded: true })
      expect(n.data?.sources?.every((s) => s.fileId === 'f-pdf' && s.kind === 'file')).toBe(true)
    }
  })

  it('leaves general knowledge in a file map ungrounded and without a citation', async () => {
    const model = scripted({ boxes: [{ key: 'g', name: 'Water', nodes: [node('k1', { pages: [1] }), node('k2', { general: true, pages: [1] })] }] })
    const { concepts } = await run(model, mapJob({ kind: 'file', fileId: 'f-pdf' }))
    expect(concepts.map((n) => [n.title, n.data?.origin, n.data?.sources])).toEqual([
      ['Idea k1', { by: 'ai', grounded: true }, [{ fileId: 'f-pdf', page: 1, kind: 'file' }]],
      ['Idea k2', { by: 'ai', grounded: false }, undefined],
    ])
  })

  it('grounds pasted material unless the model marks a node general, and never grounds a topic', async () => {
    const map = { boxes: [{ key: 'g', name: 'Water', nodes: [node('k1'), node('k2', { general: true })] }] }
    const text = await run(scripted(map), mapJob({ kind: 'text', text: 'Ice melts at 0 degrees Celsius.' }))
    expect(text.concepts.map((n) => n.data?.origin)).toEqual([
      { by: 'ai', grounded: true },
      { by: 'ai', grounded: false },
    ])
    const topic = await run(scripted(map), mapJob({ kind: 'topic', topic: 'Water' }))
    expect(topic.concepts.map((n) => n.data?.origin)).toEqual([
      { by: 'ai', grounded: false },
      { by: 'ai', grounded: false },
    ])
  })

  it('marks a Friend starter map as suggested by Friend', async () => {
    const script: FakeScript = (call) => (call.task === 'friend' ? { intent: 'build_map', reply: 'Here is a starter map.', goal: 'Water' } : defaultScript(call))
    const request: AiJobRequest = { kind: 'chat', boardId: 'b1', baseVersion: 2, conversationId: null, message: 'I want to learn about water' }
    const { concepts } = await run(new FakeModelAdapter({ script }), request)
    expect(concepts.length).toBeGreaterThan(0)
    for (const n of concepts) expect(n.data?.origin).toEqual({ by: 'friend', grounded: false })
  })
})

describe('discrepancy checks (LX27)', () => {
  it('keeps the material on the node and adds a note about it, citing the page, with a warning', async () => {
    const fake = new FakeModelAdapter()
    const { concepts, notes, checkEdges, warnings } = await run(fake, mapJob({ kind: 'file', fileId: 'f-pdf' }))
    expect(fake.calls[0].messages[0].content).toContain(PLANTED_ERROR.says)
    // Five concepts as the model wrote them: nothing was replaced or dropped.
    expect(concepts).toHaveLength(5)
    const about = concepts.find((n) => n.title.startsWith('Key ideas'))!
    expect(notes).toHaveLength(1)
    const [note] = notes
    expect(note).toMatchObject({ kind: 'note', clusterId: about.clusterId, title: `Check: ${about.title}` })
    expect(note.data?.content?.split('\n')).toEqual([
      `The material says: ${PLANTED_ERROR.says}`,
      `Another view: ${PLANTED_ERROR.alternative}`,
      `Reference: ${PLANTED_ERROR.reference}`,
      'Case: possible error in the material.',
      "Your map keeps the material's version. Change the card only if you agree after checking.",
    ])
    expect(note.data?.sources).toEqual([{ fileId: 'f-pdf', page: 2, kind: 'file' }])
    expect(note.data?.origin).toEqual({ by: 'ai', grounded: false })
    expect(checkEdges).toEqual([expect.objectContaining({ from: note.id, to: about.id, label: 'custom', customLabel: CHECK_LABEL })])
    // The note sits under the node it is about.
    expect(note.y).toBeGreaterThan(about.y)
    expect(warnings).toContain(`Found a point where the material may be wrong or disputed: see the note "Check: ${about.title}". The map keeps the material's version.`)
  })

  it('flags the planted error in pasted material too, without a page', async () => {
    const { notes } = await run(new FakeModelAdapter(), mapJob({ kind: 'text', text: `Boiling\n${PLANTED_ERROR.says}` }))
    expect(notes).toHaveLength(1)
    expect(notes[0].data?.sources).toBeUndefined()
  })

  it('asks instead of asserting when context is missing', async () => {
    const model = scripted({ boxes: [{ key: 'g', name: 'Water', nodes: [node('k1')], checks: [check('k1', { case: 'missing_context', alternative: 'Is this at sea level?' })] }] })
    const { notes } = await run(model, mapJob({ kind: 'text', text: 'Water boils at 90 degrees.' }))
    const lines = notes[0].data?.content?.split('\n')
    expect(lines).toContain('Question: Is this at sea level?')
    expect(lines).toContain('Case: missing context.')
    expect(lines?.some((l) => l.startsWith('Another view'))).toBe(false)
    expect(notes[0].data?.takeaway).toMatch(/asks you/)
  })

  it(`adds at most ${MAX_CHECKS} notes to a map, counting across boxes`, async () => {
    const model = scripted({
      boxes: [
        { key: 'a', name: 'First', nodes: [node('k1'), node('k2'), node('k3')], checks: [check('k1'), check('k2')] },
        // k1 is in the first box: a check may name any node already written.
        { key: 'b', name: 'Second', nodes: [node('k4'), node('k5')], checks: [check('k4'), check('k5'), check('k3', { case: 'interpretation' })] },
      ],
    })
    const { notes, checkEdges, warnings } = await run(model, mapJob({ kind: 'text', text: 'Notes' }))
    expect(notes.map((n) => n.title)).toEqual(['Check: Idea k1', 'Check: Idea k2', 'Check: Idea k4'])
    expect(checkEdges).toHaveLength(3)
    expect(warnings).toContain(`Left out 2 checks past the ${MAX_CHECKS}-check limit.`)
    expect(warnings).toContain(`Found 3 points where the material may be wrong or disputed: see the "Check" notes. The map keeps the material's version.`)
  })

  it('drops a check that names no node or repeats one, and keeps the rest', async () => {
    const model = scripted({ boxes: [{ key: 'g', name: 'Water', nodes: [node('k1'), node('k2')], checks: [check('nope'), check('k2'), check('k2')] }] })
    const { notes, checkEdges, warnings } = await run(model, mapJob({ kind: 'text', text: 'Notes' }))
    expect(notes.map((n) => n.title)).toEqual(['Check: Idea k2'])
    expect(checkEdges).toHaveLength(1)
    expect(warnings).toContain('Left out 1 check that pointed at no node.')
    expect(warnings).toContain('Left out 1 check on a node that already has one.')
  })

  it('keeps a box whose check is in the wrong shape, without that check', async () => {
    const model = scripted({ boxes: [{ key: 'g', name: 'Water', nodes: [node('k1'), node('k2')], checks: [check('k1', { case: 'wrong' }), check('k2')] }] })
    const { concepts, notes, warnings } = await run(model, mapJob({ kind: 'text', text: 'Notes' }))
    expect(concepts).toHaveLength(2)
    expect(notes.map((n) => n.title)).toEqual(['Check: Idea k2'])
    expect(warnings).toContain('Left out 1 check on the material that the model wrote in the wrong shape.')
  })

  it('leaves a check out when the proposal has no room for another node', async () => {
    const nodes = Array.from({ length: MAX_DRAFT_NODES }, (_, i) => node(`k${i}`))
    const { concepts, notes, warnings } = await run(scripted({ boxes: [{ key: 'g', name: 'Full', nodes, checks: [check('k0')] }] }), mapJob({ kind: 'text', text: 'Notes' }))
    expect(concepts).toHaveLength(MAX_DRAFT_NODES)
    expect(notes).toEqual([])
    expect(warnings).toContain('Left out 1 check: the proposal has no room for more nodes.')
  })

  it('brings the note back when the outline is served from the cache', async () => {
    const fake = new FakeModelAdapter()
    const ports = boardPorts()
    await run(fake, mapJob({ kind: 'file', fileId: 'f-pdf' }), ports)
    const again = await run(fake, mapJob({ kind: 'file', fileId: 'f-pdf' }), ports)
    expect(fake.calls).toHaveLength(1)
    expect(again.notes).toHaveLength(1)
    expect(again.notes[0].data?.sources).toEqual([{ fileId: 'f-pdf', page: 2, kind: 'file' }])
  })
})
