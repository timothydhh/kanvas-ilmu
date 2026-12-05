import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import type { AiJobRequest, AiStreamEvent, AssistantHistory, AssistantRequest } from '../../../../src/shared/ai'
import type { BoardSnapshot } from '../../../../src/shared/types'
import { MIME } from '../extract/testFiles'
import { defaultScript, FakeModelAdapter, type FakeScript } from '../fakeModel'
import { MemoryAiPorts } from '../memoryPorts'
import { ModelError } from '../model'
import { createAiRoutes, type AiEnv } from '../routes'
import { EVIDENCE_CHARS, PAGE_CHARS } from './factCheck'
import { answerEvidence, answerVerdict, checkAnswer, citedFile, MAX_SENTENCES, noteAnswer, pagesOf, sentencesOf, type SeenAnswer } from './answerCheck'

// U14: an answer that cites a file is checked against that file on the cheap model, as one verdict on the message.

describe('answer check: pieces', () => {
  it('checks statements only: no questions, no fragments, decimals kept whole, at most MAX_SENTENCES', () => {
    expect(sentencesOf('Yes. The Calvin cycle runs in the stroma. Its pH is about 7.4 there! Want a quiz?')).toEqual(['The Calvin cycle runs in the stroma.', 'Its pH is about 7.4 there!'])
    expect(sentencesOf(Array.from({ length: 20 }, (_, i) => `Statement number ${i} is here.`).join(' '))).toHaveLength(MAX_SENTENCES)
    expect(sentencesOf('')).toEqual([])
  })

  it('reads the first cited file, its cited pages, and its stored chunks as pages', () => {
    expect(
      citedFile([
        { kind: 'node', nodeId: 'n1' },
        { kind: 'file', fileId: 'f1', page: 4 },
        { kind: 'file', fileId: 'f2', page: 1 },
        { kind: 'file', fileId: 'f1', page: 2 },
        { kind: 'file', fileId: 'f1', page: 4 },
      ]),
    ).toEqual({ fileId: 'f1', pages: [4, 2] })
    expect(citedFile([{ kind: 'node', nodeId: 'n1' }])).toBeNull()
    expect(
      pagesOf([
        { index: 2, page: 2, text: 'b2' },
        { index: 0, page: 1, text: 'a' },
        { index: 1, page: 2, text: 'b1' },
      ]),
    ).toEqual([
      { page: 1, text: 'a' },
      { page: 2, text: 'b1\nb2' },
    ])
  })

  it('shows the cited pages first when the file is too long for all of it, in file order', () => {
    const big = 'x'.repeat(PAGE_CHARS)
    const pages = Array.from({ length: Math.ceil(EVIDENCE_CHARS / PAGE_CHARS) + 3 }, (_, i) => ({ page: i + 1, text: big }))
    const shown = answerEvidence(pages, [pages.length])
    expect(shown.map((p) => p.page)).toContain(pages.length)
    expect(shown.length).toBe(Math.floor(EVIDENCE_CHARS / PAGE_CHARS))
    expect(shown.map((p) => p.page)).toEqual([...shown.map((p) => p.page)].sort((a, b) => a! - b!))
    expect(answerEvidence([{ page: 1, text: '  ' }], [1])).toEqual([])
  })

  it('folds the sentences into one verdict: a contradiction first, then how much is beyond the material', () => {
    const s = ['One.', 'Two.', 'Three.']
    const draft = (...verdicts: ('backed' | 'beyond' | 'contradicted')[]) => ({ checks: verdicts.map((verdict, i) => ({ id: `s${i + 1}`, verdict, note: verdict === 'backed' ? '' : `note ${i + 1}` })) })
    expect(answerVerdict(draft('backed', 'backed', 'backed'), s, 'm1')).toEqual({ target: { messageId: 'm1' }, verdict: 'supported' })
    expect(answerVerdict(draft('backed', 'beyond', 'contradicted'), s, 'm1')).toEqual({ target: { messageId: 'm1', quote: 'Three.' }, verdict: 'unsupported', note: 'note 3' })
    expect(answerVerdict(draft('backed', 'beyond', 'backed'), s, 'm1')).toMatchObject({ verdict: 'partly', note: 'Part of this answer goes beyond your material.' })
    expect(answerVerdict(draft('beyond', 'beyond'), s, 'm1')).toMatchObject({ verdict: 'unsupported', note: "Your material doesn't cover this answer; it rests on general knowledge." })
    expect(answerVerdict({ checks: [{ id: 's9', verdict: 'contradicted', note: '' }, { id: 'x', verdict: 'backed', note: '' }] }, s, 'm1')).toBeNull()
  })

  it('charges a failed check and throws, and makes no call with nothing to check', async () => {
    const usage = { model: 'cheap', tokensIn: 50, tokensOut: 0, costUsd: 0.001 }
    const checker = new FakeModelAdapter({
      script: () => {
        throw new ModelError('provider_error', 'busy', true, usage)
      },
    })
    const charged: number[] = []
    const run = { checker, messageId: 'm1', pages: [{ page: 1, text: 'Mitochondria make ATP.' }], cited: [1], charge: (u: { tokensIn: number }) => charged.push(u.tokensIn) }
    await expect(checkAnswer({ ...run, text: 'Mitochondria make ATP for the cell.' })).rejects.toThrow('busy')
    expect(charged).toEqual([50])
    expect(await checkAnswer({ ...run, text: 'Yes!' })).toBeNull()
    expect(checker.calls).toHaveLength(1)
  })

  it('notes the last message and its sources, passes every event on, and closes the stream it reads', async () => {
    let closed = false
    async function* turn(): AsyncGenerator<AiStreamEvent, string> {
      try {
        yield { type: 'message_start', messageId: 'm1' }
        yield { type: 'message_delta', messageId: 'm1', text: 'First ' }
        yield { type: 'message_delta', messageId: 'm1', text: 'answer.' }
        yield { type: 'message_end', messageId: 'm1' }
        yield { type: 'sources', messageId: 'm1', sources: [{ kind: 'node', nodeId: 'n1' }] }
        yield { type: 'progress', stage: 'ingest', fraction: 0.1 }
        return 'result'
      } finally {
        closed = true
      }
    }
    const seen: SeenAnswer = { text: '' }
    const out: AiStreamEvent[] = []
    const watched = noteAnswer(turn(), seen)
    let next = await watched.next()
    while (!next.done) {
      out.push(next.value)
      next = await watched.next()
    }
    expect(next.value).toBe('result')
    expect(out).toHaveLength(6)
    expect(seen).toEqual({ messageId: 'm1', text: 'First answer.', sources: [{ kind: 'node', nodeId: 'n1' }] })

    closed = false
    const early = noteAnswer(turn(), { text: '' })
    await early.next()
    await early.return('stopped')
    expect(closed).toBe(true)
  })
})

const OWNER = 'u-owner'
const board: BoardSnapshot = {
  clusters: [{ id: 'c1', name: 'Photosynthesis', theme: 'emerald', x: 0, y: 0, w: 600, h: 400 }],
  nodes: [
    { id: 'calvin', clusterId: 'c1', kind: 'concept', title: 'Calvin cycle', takeaway: 'Fixes CO2 into sugar.', x: 40, y: 40, sources: [{ fileId: 'f1', page: 2, kind: 'file' }] },
    { id: 'light', clusterId: 'c1', kind: 'concept', title: 'Light reactions', x: 300, y: 40 },
  ],
  edges: [],
}

async function setup(o: { answer?: string; checker?: FakeModelAdapter | null; friend?: unknown } = {}) {
  const ports = new MemoryAiPorts()
  ports.addBoard('b1', { snapshot: board, version: 1, members: { [OWNER]: 'owner' } })
  ports.addFile({ id: 'f1', name: 'photosynthesis.pdf', mimeType: MIME.pdf, bytes: new Uint8Array(), readers: [OWNER] })
  await ports.chunks.replace({ id: OWNER }, 'f1', 'extract-1', [
    { index: 0, page: 1, text: 'Light reactions make ATP and NADPH in the thylakoids.' },
    { index: 1, page: 2, text: 'The Calvin cycle uses ATP and NADPH to fix carbon dioxide into sugar in the stroma.' },
  ])
  const script: FakeScript = (call) =>
    call.task === 'term' ? { answer: o.answer ?? 'The Calvin cycle fixes carbon dioxide into sugar. It runs in the stroma.', cards: [] } : call.task === 'friend' && o.friend ? o.friend : defaultScript(call)
  const checker = o.checker === null ? undefined : (o.checker ?? new FakeModelAdapter({ model: 'cheap' }))
  const model = new FakeModelAdapter({ script, ...(checker ? { checker } : {}) })
  const errors: string[] = []
  let n = 0
  const app = new Hono<AiEnv>()
  app.use('*', async (c, next) => {
    c.set('user', { id: OWNER })
    await next()
  })
  app.route('/ai', createAiRoutes(ports, { model, newId: (prefix) => `${prefix}-${++n}`, now: () => new Date('2026-12-05T08:00:00Z'), logError: (m) => errors.push(m) }))
  const run = async (request: AiJobRequest) => {
    const res = await app.request('/ai/jobs', { method: 'POST', body: JSON.stringify(request), headers: { 'Content-Type': 'application/json' } })
    expect(res.status).toBe(200)
    return (await res.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as AiStreamEvent)
  }
  const ask = async (request: Omit<AssistantRequest, 'boardId' | 'baseVersion'>) => {
    const res = await app.request('/ai/assistant', { method: 'POST', body: JSON.stringify({ boardId: 'b1', baseVersion: 1, ...request }), headers: { 'Content-Type': 'application/json' } })
    expect(res.status).toBe(200)
    return (await res.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as AiStreamEvent)
  }
  const history = async (conversationId: string) => (await (await app.request(`/ai/boards/b1/conversations/${conversationId}`)).json()) as AssistantHistory
  return { run, ask, history, ports, model, checker, errors }
}

const explain: AiJobRequest = { kind: 'explain_term', boardId: 'b1', baseVersion: 1, nodeId: 'calvin', term: 'Calvin cycle', action: 'explain' }
const types = (evs: AiStreamEvent[]) => evs.map((e) => e.type)
const messageIdOf = (evs: AiStreamEvent[]) => evs.flatMap((e) => (e.type === 'message_start' ? [e.messageId] : []))[0]

describe('answer check: POST /ai/jobs (U14)', () => {
  it('checks an explain answer against the page its node cites, before done, and charges it to the job', async () => {
    const { run, ports, checker } = await setup()
    const evs = await run(explain)
    expect(types(evs).slice(-4)).toEqual(['sources', 'fact_check', 'usage', 'done'])
    expect(evs.find((e) => e.type === 'sources')).toMatchObject({
      sources: [
        { kind: 'node', nodeId: 'calvin' },
        { kind: 'file', fileId: 'f1', page: 2 },
      ],
    })
    expect(evs.find((e) => e.type === 'fact_check')).toEqual({ type: 'fact_check', checks: [{ target: { messageId: messageIdOf(evs) }, verdict: 'supported' }] })
    const call = checker!.calls[0]
    expect(call.task).toBe('check')
    // A short file is shown whole, in file order.
    expect(call.messages[0].content).toMatch(/\[page 1\][\s\S]*\[page 2\][\s\S]*Answer:/)
    expect(call.messages[0].content).toContain('s1: The Calvin cycle fixes carbon dioxide into sugar.')
    // The check's tokens are in the job record and the usage event, on top of the answer's.
    const tokensOf = (p: typeof ports, e: AiStreamEvent[]) => p.job(e[0].type === 'job' ? e[0].jobId : '')?.result?.tokensIn ?? 0
    const plain = await setup({ checker: null })
    const unchecked = await plain.run(explain)
    expect(tokensOf(ports, evs)).toBeGreaterThan(tokensOf(plain.ports, unchecked))
    expect(evs.find((e) => e.type === 'usage')).toMatchObject({ tokensIn: tokensOf(ports, evs) })
  })

  it('flags an answer the page contradicts, quoting the sentence', async () => {
    const { run } = await setup({ answer: 'The Calvin cycle runs in the stroma. It releases oxygen WRONG.' })
    const check = (await run(explain)).find((e) => e.type === 'fact_check')
    expect(check).toMatchObject({ checks: [{ verdict: 'unsupported', target: { quote: 'It releases oxygen WRONG.' }, note: 'The pages say otherwise.' }] })
  })

  it('checks a Friend answer about a selected node too', async () => {
    const { run, checker } = await setup({ friend: { intent: 'answer', reply: 'The Calvin cycle makes sugar from carbon dioxide. It also BEYOND powers the moon.' } })
    const evs = await run({ kind: 'chat', boardId: 'b1', baseVersion: 1, conversationId: null, message: 'What is the Calvin cycle?', selection: { nodeIds: ['calvin'], clusterIds: [] } })
    expect(evs.find((e) => e.type === 'fact_check')).toEqual({ type: 'fact_check', checks: [{ target: { messageId: messageIdOf(evs) }, verdict: 'partly', note: 'Part of this answer goes beyond your material.' }] })
    expect(types(evs).slice(-3)).toEqual(['fact_check', 'usage', 'done'])
    expect(checker!.calls).toHaveLength(1)
  })

  it('makes no check without a checker, for an answer that cites no file, or after a failed call', async () => {
    const none = await setup({ checker: null })
    expect(types(await none.run(explain))).not.toContain('fact_check')

    const general = await setup()
    const evs = await general.run({ ...explain, nodeId: 'light', term: 'Light reactions' })
    expect(evs.find((e) => e.type === 'sources')).toMatchObject({ sources: [{ kind: 'node', nodeId: 'light' }] })
    expect(types(evs)).not.toContain('fact_check')
    expect(general.checker!.calls).toHaveLength(0)

    const down = new FakeModelAdapter({
      script: () => {
        throw new ModelError('provider_error', 'busy', true)
      },
    })
    const failing = await setup({ checker: down })
    const after = await failing.run(explain)
    expect(types(after)).not.toContain('fact_check')
    expect(after[after.length - 1].type).toBe('done')
    expect(failing.errors).toEqual(['answer fact-check failed'])
  })
})

describe('answer check: kept for a reload (U14)', () => {
  it("keeps an answer's chips and badge with the message, so the history shows them again", async () => {
    const { ask, history } = await setup({ friend: { intent: 'answer', reply: 'The Calvin cycle makes sugar from carbon dioxide.' } })
    const explained = await ask({ message: 'What is the Calvin cycle?' })
    const job = explained.find((e) => e.type === 'job')
    const conversationId = job?.type === 'job' ? job.conversationId ?? '' : ''
    expect(conversationId).not.toBe('')
    const live = explained.find((e) => e.type === 'sources')

    // A Friend answer in the same conversation keeps its chips, and its badge, which is added once its check finishes.
    const friend = await ask({ message: 'Why does it need ATP?', conversationId, selection: { nodeIds: ['calvin'], clusterIds: [] } })
    const friendSources = friend.find((e) => e.type === 'sources')
    const friendCheck = friend.find((e) => e.type === 'fact_check')
    expect(friendCheck).toBeDefined()

    const { messages } = await history(conversationId)
    expect(messages.map((m) => m.role)).toEqual(['user', 'friend', 'user', 'friend'])
    expect(messages[1]).toMatchObject({ sources: live?.type === 'sources' ? live.sources : [], check: { verdict: 'supported' } })
    expect(messages[1].sources).toContainEqual({ kind: 'file', fileId: 'f1', page: 2 })
    expect(messages[3]).toMatchObject({ sources: friendSources?.type === 'sources' ? friendSources.sources : [] })
    const { verdict, note } = friendCheck?.type === 'fact_check' ? friendCheck.checks[0] : { verdict: undefined, note: undefined }
    expect(messages[3].check).toEqual({ verdict, ...(note ? { note } : {}) })
    // Friend's own state never leaves the server.
    expect(JSON.stringify(messages)).not.toContain('friend_state')
  })

  it('keeps an empty source list too, which the chat shows as general knowledge, with no badge', async () => {
    const { ask, history } = await setup({ friend: { intent: 'answer', reply: 'Air scatters blue light more than red light.' } })
    const evs = await ask({ message: 'Why is the sky blue?' })
    expect(evs.find((e) => e.type === 'sources')).toMatchObject({ sources: [] })
    const job = evs.find((e) => e.type === 'job')
    const { messages } = await history(job?.type === 'job' ? job.conversationId ?? '' : '')
    expect(messages[1].sources).toEqual([])
    expect(messages[1].check).toBeUndefined()
  })
})

