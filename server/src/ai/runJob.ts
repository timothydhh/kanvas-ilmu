import { randomUUID } from 'node:crypto'
import type { AiErrorCode, AiJobRequest, AiStage, AiStreamEvent } from '../../../src/shared/ai'
import { checkBatch, OP_SCHEMA_VERSION, type Op, type OpBatch } from '../../../src/shared/ops'
import type { GraphNode, Id } from '../../../src/shared/types'
import { HttpError } from '../errors'
import { dropKnownTitles } from './context'
import { ExpandDraftSchema, MapDraftSchema, markdownToDraft, placeExpandDraft, placeMapDraft, type ExpandDraft, type MapDraft, type PlaceableDraft } from './draft'
import { focusOnProposal, friendTurn, openConversation, usageEvent } from './friend/engine'
import { ModelError, type ModelAdapter, type ModelUsage, type StructuredRequest } from './model'
import type { AiBoard, AiCaller, AiConversation, AiFile, AiJobFinish, AiPorts } from './ports'
import { EXPAND_SYSTEM, expandMessages, outlineMessages, outlineSystem, retryNote, type OutlineMaterial } from './prompts'
import { ExtractError, fileMaterial } from './extract/material'
import { groundDraft, type Grounding } from './ground'
import { fileHashOf, outlineCacheKey, readCachedOutline, storeOutline } from './outline'
import { repairDraft, type RepairedDraft } from './validate'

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

/** Everything that can fail with a plain HTTP error happens here, before the 200 and the first event. */
export async function prepareJob(caller: AiCaller, request: AiJobRequest, ports: AiPorts): Promise<PreparedJob> {
  const board = await ports.boards.get(caller, request.boardId)
  if (request.baseVersion > board.version) {
    throw new HttpError('invalid_input', `baseVersion ${request.baseVersion} is ahead of the board (version ${board.version})`)
  }
  // Someone else's conversation, or one that is gone, is a 404 before the stream.
  const conversation = request.kind === 'chat' && request.conversationId ? await ports.conversations.get(caller, request.conversationId) : undefined
  if (request.kind === 'expand_node' && !board.snapshot.nodes.some((n) => n.id === request.nodeId)) {
    throw new HttpError('invalid_input', `node ${request.nodeId} is not on board ${board.id}`)
  }
  if (request.kind === 'generate_map' && request.targetClusterId && !board.snapshot.clusters.some((c) => c.id === request.targetClusterId)) {
    throw new HttpError('invalid_input', `box ${request.targetClusterId} is not on board ${board.id}`)
  }
  const file = request.kind === 'generate_map' && request.input.kind === 'file' ? await ports.files.get(caller, request.input.fileId) : undefined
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
 * Ops are only sent after the whole proposal passed `checkBatch`, so ops sent before an error stay valid.
 */
export async function* streamJob(job: PreparedJob, signal: AbortSignal | undefined, deps: JobDeps): AsyncGenerator<AiStreamEvent> {
  const { caller, request, board } = job
  const { ports, model } = deps
  const newId = deps.newId ?? ((prefix: string) => `${prefix}-${randomUUID()}`)
  const now = deps.now ?? (() => new Date())
  const chunkSize = deps.chunkSize ?? 6
  const usesModel = request.kind !== 'import_markdown'
  const started = Date.now()
  // Summed over every model call, failed ones included, so a retry never hides what it cost.
  const spent: { usage?: ModelUsage } = {}
  const charge = (u: ModelUsage) => {
    spent.usage = spent.usage ? addUsage(spent.usage, u) : u
  }
  let finished = false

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

    // A Friend turn (C1.11) replies, asks or points first. Only a turn that builds a starter map goes on to the pipeline below.
    const turn = request.kind === 'chat' && conversation ? yield* friendTurn({ caller, request, board, conversation }, { ports, model, batchId, signal }) : null
    if (turn) charge(turn.usage)
    if (turn && !turn.material) {
      yield usageEvent(turn.usage)
      await finish({ status: 'done' })
      yield { type: 'done', batch: null }
      return
    }

    const warnings: string[] = []
    // A Friend starter map comes from chat, not a file, so it has no pages to ground in.
    const ingested = turn?.material ? { material: turn.material, shown: [] } : await ingest(job, warnings, signal, () => now().getTime())
    yield progress('ingest')

    signal?.throwIfAborted()
    let ops: Op[]
    if (request.kind === 'expand_node') {
      const node = board.snapshot.nodes.find((n) => n.id === request.nodeId) as GraphNode
      const call = { task: 'expand', system: EXPAND_SYSTEM, messages: expandMessages(board.snapshot, node, request.mode, { selection: request.selection }), schema: ExpandDraftSchema, signal }
      // A draft whose every node repeats a title already here is retried like an unusable outline.
      const usable = (output: ExpandDraft): Usable<ExpandDraft> =>
        dropKnownTitles(output.nodes, board.snapshot, node.id).kept.length ? { ok: true, value: output } : { ok: false, problems: ['Every new node repeated a title the message already lists.'] }
      const res = await generateWithRetry(model, call, usable, charge)
      if (res.retried) warnings.push(RETRIED)
      yield progress('outline')
      yield progress('connect')
      ops = placeExpandDraft(res.value, node, request.mode, newId, { snapshot: board.snapshot, warnings })
    } else {
      let draft: PlaceableDraft
      let grounding: Grounding | undefined
      let existing: Map<string, Id> | undefined
      const targetClusterId = request.kind === 'generate_map' ? request.targetClusterId : undefined
      if (request.kind === 'import_markdown') {
        const imported = markdownToDraft(request.markdown)
        if (!imported.draft.nodes.length) throw new StreamError('input_unreadable', 'No bullet points to import. Headings become boxes and the bullets under them become nodes.')
        // No repairDraft: two bullets with the same title under different headings are both the user's.
        draft = imported.draft
        warnings.push(...imported.warnings)
      } else {
        const { material, shown, timedOut } = ingested!
        // Repairs a draft for this board (C1.3), keeping the outline as the model wrote it for the cache and grounding.
        const use = (output: MapDraft): Usable<{ outline: MapDraft; repaired: RepairedDraft }> => {
          const repaired = repairDraft(output, { snapshot: board.snapshot, targetClusterId })
          return repaired.draft.nodes.length ? { ok: true, value: { outline: output, repaired } } : { ok: false, problems: ['No new nodes were left after cleaning.', ...repaired.warnings] }
        }
        const logError = deps.logError ?? ((message: string, err: unknown) => console.error(message, err))
        const cacheKey = fileHash ? outlineCacheKey(fileHash, model.model) : null
        const cached = cacheKey ? await readCachedOutline(ports.outlineCache, cacheKey, logError) : null
        const hit = cached ? use(cached) : null
        let used: { outline: MapDraft; repaired: RepairedDraft }
        if (hit?.ok) {
          // No model call: zero tokens and zero cost show the regeneration was free (C1.9).
          charge({ model: model.model, tokensIn: 0, tokensOut: 0, costUsd: 0 })
          used = hit.value
        } else {
          const call = { task: 'outline', system: outlineSystem(material), messages: outlineMessages(material), schema: MapDraftSchema, signal }
          const res = await generateWithRetry(model, call, use, charge)
          if (res.retried) warnings.push(RETRIED)
          used = res.value
          // A read the time limit cut short may get further next time, so its outline isn't kept.
          if (cacheKey && !timedOut) await storeOutline(ports.outlineCache, cacheKey, used.outline, logError)
        }
        // From the outline before repair, which may merge nodes; placement looks the pages up by draft key.
        if (job.file) grounding = groundDraft(used.outline, job.file.id, shown)
        warnings.push(...used.repaired.warnings)
        draft = used.repaired.draft
        existing = used.repaired.existing
      }
      yield progress('outline')
      yield progress('connect')
      ops = await placeMapDraft(draft, {
        snapshot: board.snapshot,
        newId,
        anchor: request.kind === 'generate_map' ? request.anchor : undefined,
        targetClusterId,
        existing,
        grounding,
      })
    }

    signal?.throwIfAborted()
    const batch: OpBatch = {
      batchId,
      schemaVersion: OP_SCHEMA_VERSION,
      boardId: board.id,
      author: { type: 'ai', id: jobId },
      ops,
      state: 'proposed',
      baseVersion: board.version,
      createdAt: now().toISOString(),
    }
    const checked = checkBatch(board.snapshot, batch)
    if (!checked.ok) throw new StreamError('invalid_output', `The proposal failed validation: ${checked.errors[0]?.message ?? 'unknown error'}`)
    yield progress('validate')
    yield progress('layout')

    if (request.baseVersion < board.version) warnings.push('The board changed since you asked; this proposal is based on the latest version.')
    for (const message of warnings) yield { type: 'warning', message }

    for (let i = 0; i < ops.length; i += chunkSize) {
      signal?.throwIfAborted()
      yield { type: 'ops', ops: ops.slice(i, i + chunkSize) }
    }
    if (turn) yield* focusOnProposal(ops)
    const { usage } = spent
    if (usage) yield { type: 'usage', model: usage.model, tokensIn: usage.tokensIn, tokensOut: usage.tokensOut, ...(usage.costUsd !== undefined ? { costUsd: usage.costUsd } : {}) }
    await finish({ status: 'done' })
    yield { type: 'done', batch }
  } catch (err) {
    const event = toErrorEvent(err, signal, deps.logError)
    await finish({ status: event.code === 'cancelled' ? 'cancelled' : 'error', errorCode: event.code })
    yield event
  } finally {
    // The consumer stopped reading (the client went away) before a terminal event.
    if (!finished) await finish({ status: 'cancelled', errorCode: 'cancelled' })
  }
}

const RETRIED = 'The first answer could not be used, so the model was asked once more. Usage covers both calls.'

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

function addUsage(a: ModelUsage, b: ModelUsage): ModelUsage {
  const cost = a.costUsd === undefined && b.costUsd === undefined ? undefined : (a.costUsd ?? 0) + (b.costUsd ?? 0)
  return { model: b.model, tokensIn: a.tokensIn + b.tokensIn, tokensOut: a.tokensOut + b.tokensOut, ...(cost === undefined ? {} : { costUsd: cost }) }
}

/** `shown`: the pages or slides whose text is in the material, for grounding. */
async function ingest(
  { request, file }: PreparedJob,
  warnings: string[],
  signal: AbortSignal | undefined,
  now: () => number,
): Promise<{ material: OutlineMaterial; shown: number[]; timedOut?: boolean } | null> {
  if (request.kind !== 'generate_map') return null
  const input = request.input
  if (input.kind === 'topic') return { material: { topic: input.topic }, shown: [] }
  if (input.kind === 'text') return { material: { text: input.text }, shown: [] }
  if (input.kind === 'url') throw new StreamError('input_unreadable', 'Reading web pages is not available yet.')
  if (!file) throw new StreamError('input_unreadable', "Can't read this file.")
  // Small files are read inline for now; long ones are cut to the prompt budget with a warning.
  try {
    const { material, shown, warning, timedOut } = await fileMaterial(file, { signal, now })
    if (warning) warnings.push(warning)
    return { material, shown, timedOut }
  } catch (err) {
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
  return { input: 'markdown' }
}

function toErrorEvent(err: unknown, signal: AbortSignal | undefined, logError: JobDeps['logError']): Extract<AiStreamEvent, { type: 'error' }> {
  if (signal?.aborted) return { type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false }
  if (err instanceof StreamError || err instanceof ModelError) return { type: 'error', code: err.code, message: err.message, retryable: err.retryable }
  ;(logError ?? ((m, e) => console.error(m, e)))('ai job failed', err)
  return { type: 'error', code: 'internal', message: 'Something went wrong while making the proposal.', retryable: true }
}
