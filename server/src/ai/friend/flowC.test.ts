import { describe, expect, it } from 'vitest'
import type { AiJobRequest, AiStreamEvent } from '../../../../src/shared/ai'
import { demoBoard } from '../../../../src/shared/fixtures/demoBoard'
import { applyOps, checkBatch, type OpBatch } from '../../../../src/shared/ops'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { defaultScript, FakeModelAdapter, type FakeScript } from '../fakeModel'
import { MemoryAiPorts } from '../memoryPorts'
import type { AiPorts } from '../ports'
import { prepareJob, streamJob } from '../runJob'
import { MERGE_CHIPS, NEXT_CHIPS } from './engine'
import { PROMPT_FIELDS } from './prompt'

// Study Friend Flow C (C2.3, FR7 to FR10) through the same prepareJob and streamJob as the route, on the default fake.

const OWNER = { id: 'u-owner' }
const NOTES = '# NLP lecture notes\n\nTokenization splits text into tokens.\n\nAttention lets a model weigh every token.\n'

type ChatExtra = Partial<Pick<Extract<AiJobRequest, { kind: 'chat' }>, 'selection' | 'attachments'>>

function setup(options: { board?: BoardSnapshot; script?: FakeScript; ports?: (p: MemoryAiPorts) => AiPorts } = {}) {
  const memory = new MemoryAiPorts()
  memory.addBoard('b1', { snapshot: options.board ?? demoBoard, version: 1, members: { [OWNER.id]: 'owner' } })
  memory.addFile({ id: 'f-notes', name: 'notes.md', mimeType: 'text/markdown', bytes: new TextEncoder().encode(NOTES), readers: [OWNER.id] })
  memory.addFile({ id: 'f-zip', name: 'slides.zip', mimeType: 'application/zip', bytes: new Uint8Array([80, 75, 3, 4]), readers: [OWNER.id] })
  const ports = options.ports ? options.ports(memory) : memory
  const fake = new FakeModelAdapter(options.script ? { script: options.script } : {})
  let n = 0
  const newId = (prefix: string) => `${prefix}-${++n}`
  let conversationId: string | null = null
  /** One turn in the running conversation, at the board's current version. */
  const say = async (message: string, extra: ChatExtra = {}) => {
    const { version } = await memory.boards.get(OWNER, 'b1')
    const job = await prepareJob(OWNER, { kind: 'chat', boardId: 'b1', baseVersion: version, conversationId, message, ...extra }, ports)
    const events: AiStreamEvent[] = []
    for await (const e of streamJob(job, undefined, { ports, model: fake, newId })) events.push(e)
    if (events[0]?.type === 'job' && events[0].conversationId) conversationId = events[0].conversationId
    return events
  }
  /** The user accepts the last proposal. */
  const accept = async (batch: OpBatch) => {
    const b = await memory.boards.get(OWNER, 'b1')
    memory.setBoard('b1', applyOps(b.snapshot, batch.ops), b.version + 1)
  }
  const prompts = () => fake.calls.filter((c) => c.task === 'friend').map((c) => c.messages[0].content)
  const tasks = () => fake.calls.map((c) => c.task)
  const stored = async () => memory.conversations.recentMessages(OWNER, conversationId!, 100)
  return { memory, fake, say, accept, prompts, tasks, stored }
}

const last = (evs: AiStreamEvent[]) => evs[evs.length - 1]
const replyOf = (evs: AiStreamEvent[]) => evs.flatMap((e) => (e.type === 'message_delta' ? [e.text] : [])).join('')
const actionsOf = (evs: AiStreamEvent[]) => evs.flatMap((e) => (e.type === 'action' ? [e.action] : []))
const chipsOf = (evs: AiStreamEvent[]) => evs.flatMap((e) => (e.type === 'choices' ? e.options.map((o) => o.label) : []))
const warningsOf = (evs: AiStreamEvent[]) => evs.flatMap((e) => (e.type === 'warning' ? [e.message] : []))
const promptLine = (prompt: string, label: string) => new RegExp(`^${label}: (.+)$`, 'm').exec(prompt)?.[1]
const doneBatch = (evs: AiStreamEvent[]): OpBatch => {
  const end = last(evs)
  if (end.type !== 'done' || !end.batch) throw new Error(`stream ended with ${JSON.stringify(end)}`)
  return end.batch
}

describe('FR7: what should I do next', () => {
  it('flies to the first node on the path and offers the brief or a quiz', async () => {
    const { say, prompts, stored } = setup()
    const evs = await say('What should I do next?')
    expect(actionsOf(evs)).toEqual([{ kind: 'focus', target: { nodeId: 'n1' } }])
    expect(chipsOf(evs)).toEqual([NEXT_CHIPS.open_brief, NEXT_CHIPS.quiz])
    expect(replyOf(evs)).toBe('Next up: Tokenization. Want to open its brief?')
    expect(last(evs)).toEqual({ type: 'done', batch: null })
    expect(JSON.parse(promptLine(prompts()[0], PROMPT_FIELDS.next)!)).toEqual({
      node: 'Tokenization',
      box: '1. Fundamentals & Text',
      reason: 'start',
      status: 'not started',
      understood: '0 of 12 topics on this map',
    })
    // Chips under a pick are not a clarifying question, so a new goal still gets all its questions.
    expect((await stored())[1].actions.map((a) => a.kind)).toEqual(['focus', 'choices'])
    await say('I want to learn statistics too')
    expect(prompts()[1]).toContain(`${PROMPT_FIELDS.questionsLeft}: 3`)
  })

  it('reads private mastery: what leads in is done, so the next node is picked', async () => {
    const { memory, say, prompts } = setup()
    for (const id of ['n1', 'n2', 'n3']) memory.setProgress('b1', OWNER.id, id, 'mastered')
    memory.setProgress('b1', 'someone-else', 'n4', 'learning')
    const evs = await say('apa selanjutnya?')
    expect(actionsOf(evs)).toEqual([{ kind: 'focus', target: { nodeId: 'n4' } }])
    expect(JSON.parse(promptLine(prompts()[0], PROMPT_FIELDS.next)!)).toMatchObject({ node: 'One-Hot Encoding', reason: 'next', after: 'Tokenization', understood: '3 of 12 topics on this map' })
  })

  it('falls back to path order when the port gives no mastery', async () => {
    const { say } = setup({
      ports: (memory) => ({ ...memory, boards: { get: async (...args) => ({ ...(await memory.boards.get(...args)), progress: undefined }) } }),
    })
    expect(actionsOf(await say('What should I do next?'))).toEqual([{ kind: 'focus', target: { nodeId: 'n1' } }])
  })

  it('ignores statuses when progress tracking is off (LX15)', async () => {
    const { memory, say, prompts } = setup()
    memory.setProgress('b1', OWNER.id, 'n1', 'mastered')
    memory.setProgressTracking('b1', OWNER.id, false)
    expect(actionsOf(await say('What should I do next?'))).toEqual([{ kind: 'focus', target: { nodeId: 'n1' } }])
    expect(prompts()[0]).toContain('Progress tracking: off')
    expect(JSON.parse(promptLine(prompts()[0], PROMPT_FIELDS.next)!)).toEqual({ node: 'Tokenization', box: '1. Fundamentals & Text', reason: 'start' })
  })

  it('points at nothing when the board has nothing to study, or everything is understood', async () => {
    const empty = setup({ board: { clusters: [], nodes: [], edges: [] } })
    const evs = await empty.say('What should I do next?')
    expect(actionsOf(evs)).toEqual([])
    expect(chipsOf(evs)).toEqual([])
    expect(promptLine(empty.prompts()[0], PROMPT_FIELDS.next)).toBe('{"node":null,"why":"the board has no topics yet"}')

    const done = setup()
    for (const n of demoBoard.nodes) done.memory.setProgress('b1', OWNER.id, n.id, 'mastered')
    expect(actionsOf(await done.say('What should I do next?'))).toEqual([])
  })

  it("opens the brief when the chip is tapped, and uses the model's chip labels in the user's language", async () => {
    const script: FakeScript = (call) =>
      call.task === 'friend' && /"Selanjutnya\?"$/m.test(call.messages[0].content)
        ? { intent: 'next', reply: 'Berikutnya: Tokenization.', choices: { options: ['Buka ringkasan', 'Kuis aku'], multi: false } }
        : defaultScript(call)
    const { say } = setup({ script })
    expect(chipsOf(await say('Selanjutnya?'))).toEqual(['Buka ringkasan', 'Kuis aku'])
    const opened = await say('Buka ringkasan')
    expect(actionsOf(opened)).toEqual([{ kind: 'open_brief', nodeId: 'n1' }])
  })
})

describe('FR8: explain from chat', () => {
  it('explains the selected node simpler and proposes an analogy, through the expand pipeline', async () => {
    const { say, tasks, stored } = setup()
    const evs = await say('Explain this simpler', { selection: { nodeIds: ['n8'], clusterIds: [] } })
    expect(tasks()).toEqual(['friend', 'expand'])
    const batch = doneBatch(evs)
    expect(checkBatch(demoBoard, batch).ok).toBe(true)
    expect(batch.ops).toEqual([
      expect.objectContaining({ op: 'add_node', title: 'Attention is like…', clusterId: 'c3' }),
      expect.objectContaining({ op: 'add_edge', to: 'n8', label: 'custom', customLabel: 'analogy' }),
    ])
    // The reply comes first, then the proposal, then the camera on the new card.
    expect(evs.findIndex((e) => e.type === 'message_end')).toBeLessThan(evs.findIndex((e) => e.type === 'ops'))
    expect(actionsOf(evs)).toEqual([{ kind: 'focus', target: { nodeId: batch.ops[0].op === 'add_node' ? batch.ops[0].id : '' } }])
    expect((await stored())[1]).toMatchObject({ role: 'friend', batchId: batch.batchId })
  })

  it('goes deeper on a node named in the message, and gives an example for the node just pointed at', async () => {
    const { say } = setup()
    expect(doneBatch(await say('Explain attention in more depth')).ops.filter((o) => o.op === 'add_node')).toHaveLength(2)
    await say('What should I do next?')
    const example = doneBatch(await say('Give me an example'))
    expect(example.ops).toEqual([expect.objectContaining({ title: 'Example of Tokenization' }), expect.objectContaining({ to: 'n1', label: 'example of' })])
  })

  it('asks which node when nothing is selected, named or pointed at, and proposes nothing', async () => {
    const { say, tasks } = setup()
    const evs = await say('Explain this simpler')
    expect(replyOf(evs)).toBe('Which node? Select it or tell me its name.')
    expect(last(evs)).toEqual({ type: 'done', batch: null })
    expect(tasks()).toEqual(['friend'])
  })

  it("proposes a 'contrasts with' link and a comparison note for a mix-up, and lights up the pair", async () => {
    const { say, tasks } = setup()
    const evs = await say("I don't get the difference between Recurrent Networks and Attention")
    expect(tasks()).toEqual(['friend'])
    const batch = doneBatch(evs)
    expect(checkBatch(demoBoard, batch).ok).toBe(true)
    expect(batch.ops).toEqual([
      expect.objectContaining({ op: 'add_node', kind: 'note', title: 'Recurrent Networks vs Attention', clusterId: 'c3' }),
      expect.objectContaining({ op: 'add_edge', from: 'n7', to: 'n8', label: 'contrasts with' }),
    ])
    expect(actionsOf(evs)).toEqual([{ kind: 'highlight', nodeIds: ['n7', 'n8'] }])
  })

  it('only answers in chat when one of the two is not on the board', async () => {
    const { say } = setup()
    const evs = await say('What is the difference between Attention and photosynthesis?')
    expect(last(evs)).toEqual({ type: 'done', batch: null })
    expect(replyOf(evs)).toMatch(/easy to mix up/)
  })
})

describe('FR9: quiz in chat', () => {
  it("asks a box's own questions one at a time, keeps the answer on the server, and grades a tapped chip", async () => {
    const { say, stored } = setup()
    const first = await say('Quiz me on this box', { selection: { nodeIds: [], clusterIds: ['c1'] } })
    expect(replyOf(first)).toBe("Let's go, one at a time.\n\nWhat does tokenization produce?")
    expect(chipsOf(first)).toEqual(['Random numbers', 'Tokens', 'Images'])
    // The answer key never reaches the client.
    expect(JSON.stringify(first)).not.toContain('friend_state')
    expect((await stored())[1].actions.map((a) => a.kind)).toEqual(['choices', 'friend_state'])

    const second = await say('Tokens')
    expect(actionsOf(second)).toEqual([{ kind: 'set_mastery', nodeId: 'n1', status: 'mastered' }])
    expect(replyOf(second)).toBe('Right!\n\nDo transformer models usually remove stop words?')
    expect(chipsOf(second)).toEqual(['Yes, always', 'No, they usually keep them'])
  })

  it('grades a wrong answer given by letter, and an understood node goes to needs review', async () => {
    const { memory, say } = setup()
    memory.setProgress('b1', OWNER.id, 'n1', 'mastered')
    await say('Quiz me on Tokenization')
    const graded = await say('a')
    expect(actionsOf(graded)).toEqual([{ kind: 'set_mastery', nodeId: 'n1', status: 'review' }])
    expect(replyOf(graded)).toBe(`Not quite: it's "Tokens". That's the quiz: 0 of 1 right.`)
    expect(chipsOf(graded)).toEqual([])
  })

  it('leaves an answer in words to the model, and ends when the quiz has no topics left', async () => {
    const { say, prompts } = setup()
    const first = await say('Quiz me on attention')
    expect(replyOf(first)).toBe("Let's go, one at a time.\n\nWhich one is attention about?")
    const graded = await say('I think it is about weighing tokens')
    expect(JSON.parse(promptLine(prompts()[1], PROMPT_FIELDS.quiz)!)).toMatchObject({ userPicked: null, correct: null, rightAnswer: 'The idea of attention', topicsLeft: [] })
    // The fake judges an answer in words as wrong, and a node not started goes to learning.
    expect(actionsOf(graded)).toEqual([{ kind: 'set_mastery', nodeId: 'n8', status: 'learning' }])
    expect(chipsOf(graded)).toEqual([])
  })

  it('saves nothing to progress when tracking is off (LX15)', async () => {
    const { memory, say } = setup()
    memory.setProgressTracking('b1', OWNER.id, false)
    await say('Quiz me on this box', { selection: { nodeIds: [], clusterIds: ['c1'] } })
    const graded = await say('Tokens')
    expect(replyOf(graded)).toMatch(/^Right!/)
    expect(actionsOf(graded)).toEqual([])
  })

  it('starts a new quiz when the user names a new subject instead of answering', async () => {
    const script: FakeScript = (call) =>
      call.task === 'friend' && /"Quiz me on Attention instead"$/m.test(call.messages[0].content)
        ? { intent: 'quiz', reply: 'Sure, switching.', query: 'Attention', question: { about: 'Attention', q: 'What does attention weigh?', options: ['Tokens', 'Pixels'], answer: 0 } }
        : defaultScript(call)
    const { say, stored } = setup({ script })
    await say('Quiz me on this box', { selection: { nodeIds: [], clusterIds: ['c1'] } })
    const switched = await say('Quiz me on Attention instead')
    expect(actionsOf(switched)).toEqual([])
    expect(replyOf(switched)).toBe('Sure, switching.\n\nWhat does attention weigh?')
    expect((await stored())[3].actions[1]).toMatchObject({ kind: 'friend_state', state: { scope: ['n8'], asked: ['n8'], graded: 0 } })
  })

  it('drops the quiz when the user asks for something else', async () => {
    const { say } = setup()
    await say('Quiz me on this box', { selection: { nodeIds: [], clusterIds: ['c1'] } })
    const moved = await say('Where is attention?')
    expect(actionsOf(moved)).toEqual([{ kind: 'focus', target: { nodeId: 'n8' } }])
    expect(actionsOf(await say('Tokens'))).toEqual([])
  })
})

describe('FR10: upload mid-chat', () => {
  it('maps the file next to the starter map, grounded in it, and offers how to merge', async () => {
    const { say, tasks, stored } = setup()
    const evs = await say('Here are my lecture notes', { attachments: [{ fileId: 'f-notes' }] })
    expect(tasks()).toEqual(['friend', 'outline'])
    expect(chipsOf(evs)).toEqual(Object.values(MERGE_CHIPS))
    const batch = doneBatch(evs)
    expect(checkBatch(demoBoard, batch).ok).toBe(true)
    const nodes = batch.ops.filter((o) => o.op === 'add_node')
    expect(nodes.length).toBeGreaterThan(0)
    for (const o of nodes) expect(o).toMatchObject({ data: { sources: [{ fileId: 'f-notes' }] } })
    // Next to the existing map, not on top of it.
    const box = batch.ops.find((o) => o.op === 'add_cluster')
    expect(box?.op === 'add_cluster' && box.x).toBeGreaterThan(Math.max(...demoBoard.clusters.map((c) => c.x + c.w)))
    expect(actionsOf(evs)).toEqual([{ kind: 'focus', target: { clusterId: box?.id } }])
    expect(JSON.stringify(evs)).not.toContain('friend_state')
    expect((await stored())[1]).toMatchObject({ batchId: batch.batchId, actions: [{ kind: 'choices' }, { kind: 'friend_state', state: { kind: 'upload', fileId: 'f-notes' } }] })
  })

  it('says why a file cannot be read, with no proposal', async () => {
    const { say, tasks, prompts } = setup()
    const evs = await say('Here are my slides', { attachments: [{ fileId: 'f-zip' }] })
    expect(tasks()).toEqual(['friend'])
    expect(warningsOf(evs)).toEqual(["Can't read slides.zip: this file type isn't supported."])
    expect(replyOf(evs)).toMatch(/couldn't read that file/)
    expect(last(evs)).toEqual({ type: 'done', batch: null })
    expect(JSON.parse(promptLine(prompts()[0], PROMPT_FIELDS.attached)!)).toEqual({ name: 'slides.zip', readable: false, problem: "Can't read slides.zip: this file type isn't supported." })
  })

  it('refuses a missing file before the stream, and reads only the first of several', async () => {
    const { say } = setup()
    await expect(say('Here', { attachments: [{ fileId: 'f-gone' }] })).rejects.toMatchObject({ code: 'not_found' })
    const evs = await say('Here', { attachments: [{ fileId: 'f-notes' }, { fileId: 'f-zip' }] })
    expect(warningsOf(evs)[0]).toBe('Friend reads one file per message, so the other file was left out.')
    expect(last(evs)).toMatchObject({ type: 'done', batch: { state: 'proposed' } })
  })

  it('offers no merge on a board without a starter map', async () => {
    const { say } = setup({ board: { clusters: [], nodes: [], edges: [] } })
    const evs = await say('Here are my lecture notes', { attachments: [{ fileId: 'f-notes' }] })
    expect(chipsOf(evs)).toEqual([])
    expect(last(evs)).toMatchObject({ type: 'done', batch: { state: 'proposed' } })
  })

  it('keeps both: no proposal, and the upload stops waiting', async () => {
    const { say, prompts } = setup()
    await say('Here are my lecture notes', { attachments: [{ fileId: 'f-notes' }] })
    expect(promptLine(prompts()[0], PROMPT_FIELDS.upload)).toBeUndefined()
    const kept = await say(MERGE_CHIPS.keep)
    expect(JSON.parse(promptLine(prompts()[1], PROMPT_FIELDS.upload)!)).toEqual({ file: 'notes.md', newMapOnBoard: false, starterMap: { boxes: 4, nodes: 12 } })
    expect(last(kept)).toEqual({ type: 'done', batch: null })
    await say('Thanks')
    expect(promptLine(prompts()[2], PROMPT_FIELDS.upload)).toBeUndefined()
  })

  it('attaches the file as a source to the nodes it covers, even when its map was not accepted', async () => {
    const { say } = setup()
    await say('Here are my lecture notes', { attachments: [{ fileId: 'f-notes' }] })
    const evs = await say(MERGE_CHIPS.sources)
    const batch = doneBatch(evs)
    expect(batch.ops).toEqual([
      { op: 'update_node', id: 'n1', patch: { sources: [{ fileId: 'f-notes' }] } },
      { op: 'update_node', id: 'n8', patch: { sources: [{ fileId: 'f-notes' }] } },
    ])
    expect(checkBatch(demoBoard, batch).ok).toBe(true)
    expect(actionsOf(evs)).toEqual([{ kind: 'highlight', nodeIds: ['n1', 'n8'] }])
  })

  it('says so when no node matches the file', async () => {
    const { say, memory } = setup()
    memory.addFile({ id: 'f-bio', name: 'bio.md', mimeType: 'text/markdown', bytes: new TextEncoder().encode('# Cells\n\nMitochondria make energy.'), readers: [OWNER.id] })
    await say('My biology notes', { attachments: [{ fileId: 'f-bio' }] })
    const evs = await say('Attach it as sources')
    expect(last(evs)).toEqual({ type: 'done', batch: null })
    expect(replyOf(evs)).toBe('Nothing to change yet. Accept the new map first, or pick another option.')
  })

  it('replaces only after the new map is accepted, with the deletes in their own event and a warning', async () => {
    const { say, accept, prompts, memory } = setup()
    const mapped = doneBatch(await say('Here are my lecture notes', { attachments: [{ fileId: 'f-notes' }] }))
    const early = await say(MERGE_CHIPS.replace)
    expect(last(early)).toEqual({ type: 'done', batch: null })

    await accept(mapped)
    const evs = await say(MERGE_CHIPS.replace)
    expect(JSON.parse(promptLine(prompts()[2], PROMPT_FIELDS.upload)!)).toMatchObject({ newMapOnBoard: true })
    const opsEvents = evs.filter((e) => e.type === 'ops')
    expect(opsEvents).toEqual([{ type: 'ops', ops: ['c1', 'c2', 'c3', 'c4'].map((id) => ({ op: 'delete_cluster', id, keepNodes: false })) }])
    expect(evs[evs.indexOf(opsEvents[0]) + 1]).toMatchObject({ type: 'warning', message: expect.stringMatching(/^This proposal deletes 4 boxes .* and the 12 nodes in them/) })
    const board = (await memory.boards.get(OWNER, 'b1')).snapshot
    expect(checkBatch(board, doneBatch(evs)).ok).toBe(true)
  })
})
