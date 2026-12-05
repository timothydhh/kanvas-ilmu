import { randomUUID } from 'node:crypto'
import type { AiErrorCode, AiJobRequest, AiStage, AiStreamEvent, ExpandMode, FactCheck } from '../../../src/shared/ai'
import { checkBatch, OP_SCHEMA_VERSION, type Op, type OpBatch } from '../../../src/shared/ops'
import type { GraphNode, Id } from '../../../src/shared/types'
import { HttpError } from '../errors'
import { checkAnswer, citedFile, noteAnswer, pagesOf, type SeenAnswer } from './check/answerCheck'
import { factCheck } from './check/factCheck'
import { answerActions } from './check/kept'
import { dropKnownTitles } from './context'
import { ExpandDraftSchema, ExpandMaterialDraftSchema, markdownToDraft, placeExpandDraft, placeMapDraft, type ExpandDraft } from './draft'
import { focusOnProposal, friendTurn, openConversation, usageEvent, type FriendWork } from './friend/engine'
import { ModelError, usageOfError, type ModelAdapter, type ModelUsage, type StructuredRequest } from './model'
import type { AiBoard, AiCaller, AiConversation, AiFile, AiJobFinish, AiPorts, OutlineCachePort, OutlineKey } from './ports'
import { expandMessages, expandSystem, outlineMessages, outlineSystem, retryNote, type OutlineMaterial } from './prompts'
import type { ExtractedPage } from './extract/index'
import { ExtractError, fileMaterial } from './extract/material'
import { isImageFile } from './extract/index'
import { fileHashOf, outlineCacheKey, readCachedOutline, storeOutline } from './outline'
import { keepReadPages, nodePassages, readChunks } from './passages'
import { BoxMapSchema } from './stream/boxes'
import { CheckNotes } from './stream/checks'
import { placeBoxes, type PlaceBoxesOptions } from './stream/placeBoxes'
import { capture, streamMap, type StreamedMap } from './stream/streamMap'
import { explainTerm } from './term/answer'
import { imageMaterial } from './vision/read'

export interface JobDeps {
  ports: AiPorts
  model: ModelAdapter
  newId?: (prefix: string) => Id
  /** The clock: batch times, and the time limit on reading a file. */
  now?: () => Date
  /** Ops per `ops` event. */
  chunkSize?: number
  /** Unexpected errors. The client only ever sees `internal`. */
  logError?: (message: string, err: unknown) => void
}

/** A request whose board, node and file have been checked, so it can start streaming. */
export interface PreparedJob {
  caller: AiCaller
  request: AiJobRequest
  board: AiBoard
  file?: AiFile
  /** A chat job's existing conversation. A new one is created when the stream starts. */
  conversation?: AiConversation
}

const STAGES: AiStage[] = ['ingest', 'outline', 'connect', 'validate', 'layout']

/**
 * Everything that can fail with a plain HTTP error happens here, before the 200 and the first event.
 * `loaded` is the request's board when the caller has already read it, as the assistant does to route.
 */
export async function prepareJob(caller: AiCaller, request: AiJobRequest, ports: AiPorts, loaded?: AiBoard): Promise<PreparedJob> {
  const board = loaded ?? (await ports.boards.get(caller, request.boardId))
  if (request.baseVersion > board.version) {
    throw new HttpError('invalid_input', `baseVersion ${request.baseVersion} is ahead of the board (version ${board.version})`)
  }
  // Someone else's conversation, or one that is gone, is a 404 before the stream.
  const conversation = request.kind === 'chat' && request.conversationId ? await ports.conversations.get(caller, request.conversationId) : undefined
  if ((request.kind === 'expand_node' || request.kind === 'explain_term') && !board.snapshot.nodes.some((n) => n.id === request.nodeId)) {
    throw new HttpError('invalid_input', `node ${request.nodeId} is not on board ${board.id}`)
  }
  if (request.kind === 'generate_map' && request.targetClusterId && !board.snapshot.clusters.some((c) => c.id === request.targetClusterId)) {
    throw new HttpError('invalid_input', `box ${request.targetClusterId} is not on board ${board.id}`)
  }
  // A chat message reads its first attachment (Friend FR10); a missing file is a 404 here, as for generate_map.
  const fileId = request.kind === 'generate_map' && request.input.kind === 'file' ? request.input.fileId : request.kind === 'chat' ? request.attachments?.[0]?.fileId : undefined
  const file = fileId ? await ports.files.get(caller, fileId) : undefined
  return { caller, request, board, file, ...(conversation ? { conversation } : {}) }
}

class StreamError extends Error {
  constructor(
    public readonly code: AiErrorCode,
    message: string,
    public readonly retryable = false,
  ) {
    super(message)
  }
}

/**
 * Runs a prepared job and yields its C-3 events: `job` first, `done` or `error` last.
 * Ops are only sent once the proposal up to them has passed `checkBatch`, so ops sent before an error stay valid.
 * A map is sent box by box as the model writes it (C1.5); expand and Markdown import are sent whole.
 */
export async function* streamJob(job: PreparedJob, signal: AbortSignal | undefined, deps: JobDeps): AsyncGenerator<AiStreamEvent> {
  const { caller, request, board } = job
  const { ports, model } = deps
  const newId = deps.newId ?? ((prefix: string) => `${prefix}-${randomUUID()}`)
  const now = deps.now ?? (() => new Date())
  const chunkSize = deps.chunkSize ?? 6
  const logError = deps.logError ?? ((message: string, err: unknown) => console.error(message, err))
  const usesModel = request.kind !== 'import_markdown'
  const started = Date.now()
  // Summed over every model call, failed ones included, so a retry never hides what it cost.
  const spent: { usage?: ModelUsage } = {}
  const charge = (u: ModelUsage) => {
    spent.usage = spent.usage ? addUsage(spent.usage, u) : u
  }
  let finished = false

  // An answer that cites a file is checked against it on the cheap model (U14). It never throws: the answer stands without it.
  const checkTheAnswer = async (seen: SeenAnswer): Promise<FactCheck | null> => {
    const file = seen.sources && citedFile(seen.sources)
    if (!model.checker || !seen.messageId || !file) return null
    try {
      const pages = pagesOf(await readChunks(ports.chunks, caller, file.fileId, logError))
      return await checkAnswer({ checker: model.checker, messageId: seen.messageId, text: seen.text, pages, cited: file.pages, charge, signal })
    } catch (err) {
      signal?.throwIfAborted()
      logError('answer fact-check failed', err)
      return null
    }
  }

  // Friend stores its answer before the check finishes, so the badge is added to the stored message afterwards (U14).
  const keepCheck = async (messageId: string | undefined, check: FactCheck) => {
    if (!messageId || !ports.conversations.addActions) return
    try {
      await ports.conversations.addActions(caller, messageId, answerActions(undefined, check))
    } catch (err) {
      logError('could not keep the fact-check with its answer', err)
    }
  }

  const finish = async (result: Pick<AiJobFinish, 'status' | 'errorCode'>) => {
    if (finished) return
    finished = true
    const { usage } = spent
    await ports.jobs.finish(jobId, {
      ...result,
      latencyMs: Date.now() - started,
      ...(usage ? { model: usage.model, tokensIn: usage.tokensIn, tokensOut: usage.tokensOut, costUsd: usage.costUsd } : {}),
      ...(usesModel && model.provider ? { provider: model.provider } : {}),
    })
  }

  // Hashed once: it keys the outline cache and goes on the job record.
  const fileHash = job.file ? fileHashOf(job.file.bytes) : undefined
  // An image's text is itself a model's reading, which a second try may get right, so its outline isn't cached.
  const fromImage = job.file ? isImageFile(job.file) : false
  // Created here rather than in prepareJob, so a request refused before the stream leaves no empty conversation.
  const conversation = request.kind === 'chat' ? await openConversation(caller, request, job.conversation, ports) : undefined
  const { id: jobId } = await ports.jobs.start(caller, {
    kind: request.kind,
    boardId: board.id,
    inputRef: conversation ? { conversationId: conversation.id } : inputRefOf(request, fileHash),
    ...(usesModel ? { model: model.model, ...(model.provider ? { provider: model.provider } : {}) } : {}),
  })
  const batchId = newId('batch')
  const progress = (stage: AiStage): AiStreamEvent => ({ type: 'progress', stage, fraction: (STAGES.indexOf(stage) + 1) / STAGES.length })

  try {
    yield { type: 'job', jobId, batchId, kind: request.kind, ...(conversation ? { conversationId: conversation.id } : {}) }

    // The term menu (LX10) answers in the brief, so it skips the map stages below. Its proposal may be empty: done is null then.
    if (request.kind === 'explain_term') {
      const createdAt = now().toISOString()
      const seen: SeenAnswer = { text: '' }
      const explained = explainTerm(request, board, {
        generate: async (call) => {
          const res = await generateWithRetry(model, call, (value) => ({ ok: true, value }), charge)
          return { value: res.value, warnings: res.retried ? [RETRIED] : [] }
        },
        newId,
        batchOf: (list) => ({ batchId, schemaVersion: OP_SCHEMA_VERSION, boardId: board.id, author: { type: 'ai', id: jobId }, ops: list, state: 'proposed', baseVersion: board.version, createdAt }),
        chunkSize,
        signal,
      })
      const batch = yield* noteAnswer(explained, seen)
      const check = await checkTheAnswer(seen)
      if (check) yield { type: 'fact_check', checks: [check] }
      if (spent.usage) yield usageEvent(spent.usage)
      await finish({ status: 'done' })
      yield { type: 'done', batch }
      return
    }

    // A Friend turn (C1.11, C2.3) replies, asks or points first. Only a turn that changes the board goes on to the pipeline below.
    const answered: SeenAnswer = { text: '' }
    const turn =
      request.kind === 'chat' && conversation
        ? yield* noteAnswer(friendTurn({ caller, request, board, conversation, ...(job.file ? { file: job.file } : {}) }, { ports, model, batchId, signal, newId, now: () => now().getTime() }), answered)
        : null
    if (turn) charge(turn.usage)
    if (turn && !turn.work) {
      const check = await checkTheAnswer(answered)
      if (check) {
        yield { type: 'fact_check', checks: [check] }
        await keepCheck(answered.messageId, check)
      }
      yield usageEvent(spent.usage ?? turn.usage)
      await finish({ status: 'done' })
      yield { type: 'done', batch: null }
      return
    }

    const warnings: string[] = []
    const ingested = turn?.work ? friendMaterial(turn.work, warnings) : await ingest(job, { model, charge }, warnings, signal, () => now().getTime())
    yield progress('ingest')
    // Runs alongside the outline, so the first node isn't kept waiting. It never throws.
    const keeping = job.file && ingested?.pages ? keepReadPages(ports.chunks, caller, job.file.id, ingested.pages, logError) : undefined
    if (request.baseVersion < board.version) warnings.push('The board changed since you asked; this proposal is based on the latest version.')

    signal?.throwIfAborted()
    const createdAt = now().toISOString()
    const batchOf = (list: Op[]): OpBatch => ({
      batchId,
      schemaVersion: OP_SCHEMA_VERSION,
      boardId: board.id,
      author: { type: 'ai', id: jobId },
      ops: list,
      state: 'proposed',
      baseVersion: board.version,
      createdAt,
    })
    // Every op sent so far. Each piece is checked with all of them before it goes out.
    const ops: Op[] = []
    const check = (piece: Op[]) => {
      const checked = checkBatch(board.snapshot, batchOf([...ops, ...piece]))
      if (!checked.ok) throw new StreamError('invalid_output', `The proposal failed validation: ${checked.errors[0]?.message ?? 'unknown error'}`)
    }
    const send = function* (piece: Op[]): Generator<AiStreamEvent> {
      for (let i = 0; i < piece.length; i += chunkSize) {
        signal?.throwIfAborted()
        const chunk = piece.slice(i, i + chunkSize)
        ops.push(...chunk)
        yield { type: 'ops', ops: chunk }
      }
    }
    // Expand and Markdown import: the whole proposal is checked, then sent.
    const sendWhole = function* (piece: Op[]): Generator<AiStreamEvent> {
      yield progress('outline')
      yield progress('connect')
      signal?.throwIfAborted()
      check(piece)
      yield progress('validate')
      yield progress('layout')
      for (const message of warnings) yield { type: 'warning', message }
      yield* send(piece)
    }

    // A merge choice or a comparison (FR8, FR10) comes whole from the engine, with no second model call.
    if (turn?.work?.kind === 'ops') {
      const piece = turn.work.ops
      check(piece)
      for (const message of warnings) yield { type: 'warning', message }
      // C-3: deletes arrive in their own ops event, followed by a warning, so the UI can ask before accepting them.
      const isDelete = (o: Op) => o.op === 'delete_node' || o.op === 'delete_cluster' || o.op === 'delete_edge'
      const deletes = piece.filter(isDelete)
      yield* send(piece.filter((o) => !isDelete(o)))
      if (deletes.length) {
        ops.push(...deletes)
        yield { type: 'ops', ops: deletes }
        yield { type: 'warning', message: turn.work.deleteWarning ?? 'This proposal deletes things from your board. Check them before you accept.' }
      }
      if (spent.usage) yield usageEvent(spent.usage)
      await finish({ status: 'done' })
      yield { type: 'done', batch: batchOf(ops) }
      return
    }

    // Explaining a node from chat (FR8) runs the same expand as an `expand_node` job, with no highlighted passage.
    const expand: { nodeId: Id; mode: ExpandMode; selection?: string } | null = request.kind === 'expand_node' ? request : turn?.work?.kind === 'expand' ? turn.work : null
    if (expand) {
      const node = board.snapshot.nodes.find((n) => n.id === expand.nodeId) as GraphNode
      const chunks = await nodePassages(ports.chunks, caller, board.snapshot, node, { selection: expand.selection, logError })
      const messages = expandMessages(board.snapshot, node, expand.mode, { selection: expand.selection, chunks })
      // Passages are the student's material, so with them expand keeps it primary and flags what may be wrong (C2.5).
      const material = chunks.length > 0
      const schema: StructuredRequest<ExpandDraft>['schema'] = material ? ExpandMaterialDraftSchema : ExpandDraftSchema
      const call = { task: 'expand', system: expandSystem(material), messages, schema, signal }
      // A draft whose every node repeats a title already here is retried like an unusable outline.
      const usable = (output: ExpandDraft): Usable<ExpandDraft> =>
        dropKnownTitles(output.nodes, board.snapshot, node.id).kept.length ? { ok: true, value: output } : { ok: false, problems: ['Every new node repeated a title the message already lists.'] }
      const res = await generateWithRetry(model, call, usable, charge)
      if (res.retried) warnings.push(RETRIED)
      const notes = new CheckNotes({ newId, room: () => true })
      const placed = placeExpandDraft(res.value, node, expand.mode, newId, { snapshot: board.snapshot, warnings, origin: { by: turn ? 'friend' : 'ai', material }, notes })
      warnings.push(...notes.finish())
      yield* sendWhole(placed)
    } else if (request.kind === 'import_markdown') {
      const imported = markdownToDraft(request.markdown)
      if (!imported.draft.nodes.length) throw new StreamError('input_unreadable', 'No bullet points to import. Headings become boxes and the bullets under them become nodes.')
      // No repairDraft: two bullets with the same title under different headings are both the user's.
      warnings.push(...imported.warnings)
      yield* sendWhole(await placeMapDraft(imported.draft, { snapshot: board.snapshot, newId }))
    } else {
      // Warnings known now go first, so they show while the map builds; the dialog says "Outlining" meanwhile.
      for (const message of warnings) yield { type: 'warning', message }
      yield progress('outline')
      const { material, shown, timedOut } = ingested!
      const boxes = outlineOps({
        model,
        material,
        place: {
          snapshot: board.snapshot,
          newId,
          anchor: request.kind === 'generate_map' ? request.anchor : undefined,
          targetClusterId: request.kind === 'generate_map' ? request.targetClusterId : undefined,
          ...(job.file ? { grounding: { fileId: job.file.id, shown: new Set(shown) } } : {}),
          // A map from a Friend turn is "Suggested by Friend" (FR12); only one from a file it was given counts as grounded.
          origin: { by: turn ? 'friend' : 'ai', material: 'text' in material },
        },
        // A read the time limit cut short may get further next time, so a new outline from it isn't kept.
        cache: fileHash && !fromImage ? { port: ports.outlineCache, key: outlineCacheKey(fileHash, model.model), logError, store: !timedOut } : undefined,
        charge,
        signal,
      })
      let late: string[] = []
      for await (const piece of capture(boxes, (w) => (late = w))) {
        check(piece)
        yield* send(piece)
      }
      yield progress('connect')
      yield progress('validate')
      // U14: the new nodes against the pages they cite, on the cheap model, while the client says "Checking".
      let checks: FactCheck[] = []
      if (model.checker && job.file && ingested?.pages?.length) {
        try {
          checks = await factCheck({ checker: model.checker, ops, fileId: job.file.id, pages: ingested.pages, charge, signal })
        } catch (err) {
          if (signal?.aborted) throw err
          logError('fact-check failed', err)
          late = [...late, FACT_CHECK_FAILED]
        }
      }
      yield progress('layout')
      for (const message of late) yield { type: 'warning', message }
      if (checks.length) yield { type: 'fact_check', checks }
    }

    if (turn) yield* focusOnProposal(ops)
    if (spent.usage) yield usageEvent(spent.usage)
    await keeping
    await finish({ status: 'done' })
    yield { type: 'done', batch: batchOf(ops) }
  } catch (err) {
    const event = toErrorEvent(err, signal, deps.logError)
    await finish({ status: event.code === 'cancelled' ? 'cancelled' : 'error', errorCode: event.code })
    // What the run cost before it failed, so the client can show it.
    if (spent.usage) yield usageEvent(spent.usage)
    yield event
  } finally {
    // The consumer stopped reading (the client went away) before a terminal event.
    if (!finished) await finish({ status: 'cancelled', errorCode: 'cancelled' })
  }
}

const RETRIED = 'The first answer could not be used, so the model was asked once more. Usage covers both calls.'
const FACT_CHECK_FAILED = "The fact-check didn't finish, so no node is marked. Each node still cites its pages."

interface OutlineRun {
  model: ModelAdapter
  material: OutlineMaterial
  place: PlaceBoxesOptions
  /** Only for a file: its outline is cached by its bytes (C1.9). `store` is false when a new answer mustn't be kept. */
  cache?: { port: OutlineCachePort; key: OutlineKey; logError: (message: string, err: unknown) => void; store: boolean }
  charge: (usage: ModelUsage) => void
  signal: AbortSignal | undefined
}

/**
 * Yields a map's ops box by box (C1.5) and returns its warnings. A cached outline goes through the same placer with
 * no model call; one that adds nothing to this board falls back to the model. The model gets one retry when its
 * answer adds no node, with the reason in the system prompt (PRD §8.3 step 4). Nothing has been sent at that point,
 * so a retry never repeats a box.
 */
async function* outlineOps(o: OutlineRun): AsyncGenerator<Op[], string[], void> {
  const cached = o.cache ? await readCachedOutline(o.cache.port, o.cache.key, o.cache.logError) : null
  if (cached) {
    const placed = yield* placeBoxes(cached.boxes, o.place)
    if (placed.nodes) {
      // No model call: zero tokens and zero cost show the regeneration was free (C1.9).
      o.charge({ model: o.model.model, tokensIn: 0, tokensOut: 0, costUsd: 0 })
      return placed.warnings
    }
  }
  const system = outlineSystem(o.material)
  let problems: string[] = []
  for (const retried of [false, true]) {
    o.signal?.throwIfAborted()
    const request = { task: 'outline', system: retried ? `${system}\n\n${retryNote(problems)}` : system, messages: outlineMessages(o.material), schema: BoxMapSchema, signal: o.signal }
    let sent = false
    let map: StreamedMap | undefined
    try {
      for await (const piece of capture(streamMap(o.model, request, o.place), (m) => (map = m))) {
        sent = true
        yield piece
      }
    } catch (err) {
      // Charged whatever happens next: a run that breaks after its first box still used the model.
      const used = usageOfError(err)
      if (used) o.charge(used)
      if (sent || !(err instanceof ModelError) || err.code !== 'invalid_output') throw err
      problems = [err.message]
      continue
    }
    const { usage, complete, leftOut, boxes, warnings } = map!
    o.charge(usage)
    // Only a whole, clean answer is worth serving again; a cut or partly broken one is asked for afresh next time.
    if (o.cache?.store && complete && !leftOut) await storeOutline(o.cache.port, o.cache.key, { boxes }, o.cache.logError)
    return retried ? [RETRIED, ...warnings] : warnings
  }
  // Retryable: another try from the student can still get a usable answer, at their choice.
  throw new StreamError('invalid_output', `The model's answer could not be used, even after one retry: ${problems[0]}`, true)
}

type Usable<T> = { ok: true; value: T } | { ok: false; problems: string[] }

/**
 * Calls the model, and once more if the output misses the schema or `use` finds nothing usable in it (PRD §8.3 step 4).
 * The retry sends the same turns, with the problems added to the system prompt. Every call's usage goes to `charge`.
 */
async function generateWithRetry<O, T>(
  model: ModelAdapter,
  request: StructuredRequest<O>,
  use: (output: O) => Usable<T>,
  charge: (usage: ModelUsage) => void,
): Promise<{ value: T; retried: boolean }> {
  let problems: string[] = []
  for (const retried of [false, true]) {
    request.signal?.throwIfAborted()
    const system = retried ? `${request.system}\n\n${retryNote(problems)}` : request.system
    try {
      const res = await model.generate({ ...request, system })
      charge(res.usage)
      const used = use(res.output)
      if (used.ok) return { value: used.value, retried }
      problems = used.problems
    } catch (err) {
      if (!(err instanceof ModelError) || err.code !== 'invalid_output') throw err
      if (err.usage) charge(err.usage)
      problems = [err.message]
    }
  }
  // Retryable: another try from the student can still get a usable answer, at their choice.
  throw new StreamError('invalid_output', `The model's answer could not be used, even after one retry: ${problems[0]}`, true)
}

/** Keeps the first call's model: the job's own. A fact-check on the cheap model comes later and adds only tokens and cost. */
function addUsage(a: ModelUsage, b: ModelUsage): ModelUsage {
  const cost = a.costUsd === undefined && b.costUsd === undefined ? undefined : (a.costUsd ?? 0) + (b.costUsd ?? 0)
  return { model: a.model, tokensIn: a.tokensIn + b.tokensIn, tokensOut: a.tokensOut + b.tokensOut, ...(cost === undefined ? {} : { costUsd: cost }) }
}

/** The outline's material for a Friend turn that builds a map: the goal, or the attached file it read (FR10). */
function friendMaterial(work: FriendWork, warnings: string[]): { material: OutlineMaterial; shown: number[]; pages?: ExtractedPage[]; timedOut?: boolean } | null {
  // A starter map comes from a goal, not a file, so it has no pages to ground in.
  if (work.kind === 'map') return { material: { topic: work.topic }, shown: [] }
  if (work.kind !== 'file') return null
  if (work.warning) warnings.push(work.warning)
  // Its pages are kept for later grounding, as for a file given to generate_map.
  return { material: work.material, shown: work.shown, pages: work.pages, ...(work.timedOut ? { timedOut: true } : {}) }
}

/** `shown`: the pages or slides whose text is in the material, for grounding. */
async function ingest(
  { request, file }: PreparedJob,
  reader: ImageReader,
  warnings: string[],
  signal: AbortSignal | undefined,
  now: () => number,
): Promise<{ material: OutlineMaterial; shown: number[]; pages?: ExtractedPage[]; timedOut?: boolean } | null> {
  if (request.kind !== 'generate_map') return null
  const input = request.input
  if (input.kind === 'topic') return { material: { topic: input.topic }, shown: [] }
  if (input.kind === 'text') return { material: { text: input.text }, shown: [] }
  if (input.kind === 'url') throw new StreamError('input_unreadable', 'Reading web pages is not available yet.')
  if (!file) throw new StreamError('input_unreadable', "Can't read this file.")
  if (isImageFile(file)) return readImageFile(file, reader, warnings, signal)
  // Small files are read inline for now; long ones are cut to the prompt budget with a warning.
  try {
    const { material, shown, pages, warning, timedOut } = await fileMaterial(file, { signal, now })
    if (warning) warnings.push(warning)
    return { material, shown, pages, timedOut }
  } catch (err) {
    if (err instanceof ExtractError) throw new StreamError('input_unreadable', err.message)
    throw err
  }
}

interface ImageReader {
  model: ModelAdapter
  charge: (usage: ModelUsage) => void
}

/** An uploaded image, read by the job's model (C2.4). The read is charged even when what it found can't be used. */
async function readImageFile(file: AiFile, reader: ImageReader, warnings: string[], signal: AbortSignal | undefined) {
  try {
    const read = await imageMaterial(file, reader.model, signal)
    reader.charge(read.usage)
    warnings.push(...read.warnings)
    return { material: read.material, shown: read.shown }
  } catch (err) {
    const used = usageOfError(err)
    if (used) reader.charge(used)
    if (err instanceof ExtractError) throw new StreamError('input_unreadable', err.message)
    throw err
  }
}

function inputRefOf(request: AiJobRequest, fileHash: string | undefined): Record<string, unknown> {
  if (request.kind === 'generate_map') {
    const i = request.input
    return i.kind === 'file' ? { input: 'file', fileId: i.fileId, ...(fileHash ? { fileHash } : {}) } : { input: i.kind }
  }
  if (request.kind === 'expand_node') return { nodeId: request.nodeId, mode: request.mode }
  // The action only: the term and question are the student's text.
  if (request.kind === 'explain_term') return { nodeId: request.nodeId, action: request.action }
  return { input: 'markdown' }
}

function toErrorEvent(err: unknown, signal: AbortSignal | undefined, logError: JobDeps['logError']): Extract<AiStreamEvent, { type: 'error' }> {
  if (signal?.aborted) return { type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false }
  if (err instanceof StreamError || err instanceof ModelError) return { type: 'error', code: err.code, message: err.message, retryable: err.retryable }
  ;(logError ?? ((m, e) => console.error(m, e)))('ai job failed', err)
  return { type: 'error', code: 'internal', message: 'Something went wrong while making the proposal.', retryable: true }
}
