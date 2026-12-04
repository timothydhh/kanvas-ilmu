import { z } from 'zod'
import type { Id } from '../../../../src/shared/types'
import { HttpError } from '../../errors'
import type { AiCaller, FilesPort, QueuePort } from '../ports'
import { chunkPages, type Chunk } from './chunk'
import { EXTRACTOR_VERSION, ExtractError, extractText, type ExtractFailure } from './index'

/** Queue task kind (B1.4) that turns an uploaded file into page-referenced chunks. */
export const EXTRACT_FILE_TASK = 'extract_file'

const PayloadSchema = z.object({ fileId: z.string().min(1) })

export type ExtractFileResult =
  | { status: 'done'; fileId: Id; extractor: string; pageCount: number | null; truncated: boolean; chunks: Chunk[] }
  | { status: 'failed'; fileId: Id; extractor: string; reason: ExtractFailure; message: string }

/**
 * Where the handler keeps its result. A stand-in until C-4 has a chunk-storage port (Track B):
 * the real one stores chunks per file, readable by whoever can read the file.
 */
export interface ChunkSink {
  /** Replaces what was saved for the file before, so a task that runs twice leaves one copy. */
  save(caller: AiCaller, result: ExtractFileResult): Promise<void>
}

export interface ExtractFileTask {
  /** The user who enqueued the task: the file is read with their access. */
  caller: AiCaller
  payload: unknown
  /** Aborted when the queue gives the task up. */
  signal?: AbortSignal
}

export interface ExtractFileDeps {
  files: FilesPort
  sink: ChunkSink
}

/** Queues extraction of an uploaded file. A file already queued or running isn't queued twice. */
export function enqueueExtractFile(queue: QueuePort, caller: AiCaller, fileId: Id): Promise<{ id: Id }> {
  return queue.enqueue(caller, { kind: EXTRACT_FILE_TASK, payload: { fileId }, dedupeKey: fileId })
}

/**
 * Runs one `extract_file` task: reads the file as the caller, extracts and chunks its text, and saves the result.
 * A file that can never be read, or that the files port refuses for good, is saved as failed and not thrown, so the
 * queue doesn't retry it. Anything else (no access, the file isn't ready yet, storage is down) throws, and the queue retries.
 */
export async function handleExtractFile(task: ExtractFileTask, deps: ExtractFileDeps): Promise<ExtractFileResult> {
  const parsed = PayloadSchema.safeParse(task.payload)
  if (!parsed.success) throw new Error(`${EXTRACT_FILE_TASK} payload is invalid: ${parsed.error.message}`)
  const { fileId } = parsed.data
  let result: ExtractFileResult
  try {
    const file = await deps.files.get(task.caller, fileId)
    // An image fails here as unsupported: reading one needs a model call, which a background task never makes.
    const extraction = await extractText(file, { signal: task.signal })
    result = {
      status: 'done',
      fileId,
      extractor: EXTRACTOR_VERSION,
      pageCount: extraction.pageCount,
      truncated: extraction.truncated,
      chunks: chunkPages(extraction.pages),
    }
  } catch (err) {
    if (err instanceof ExtractError) result = { status: 'failed', fileId, extractor: EXTRACTOR_VERSION, reason: err.reason, message: err.message }
    else if (refusedForGood(err)) result = { status: 'failed', fileId, extractor: EXTRACTOR_VERSION, reason: 'unreadable', message: err.message }
    else throw err
  }
  task.signal?.throwIfAborted()
  await deps.sink.save(task.caller, result)
  return result
}

// A failed or oversized upload is as final as a file we can't read. Access refusals still throw:
// a caller who can't see the file must not get a result saved for it.
const ACCESS = new Set(['unauthorized', 'forbidden', 'not_found'])
function refusedForGood(err: unknown): err is HttpError {
  return err instanceof HttpError && !err.toBody().retryable && !ACCESS.has(err.code)
}
