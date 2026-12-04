import type { AiPorts, ChunksPort } from '../ai/ports'
import { EXTRACT_FILE_TASK, handleExtractFile, type ChunkSink } from '../ai/extract/task'
import type { Queue } from '../queue/queue'
import { CALLER_KEY } from './pgPorts'

/**
 * Stores a finished extraction through the C-4 chunks port (#94). A failed extraction stores
 * nothing: `ChunksPort.list` then answers null, the same as a file never extracted.
 */
export function chunksSink(chunks: ChunksPort): ChunkSink {
  return {
    async save(caller, result) {
      if (result.status !== 'done') return
      await chunks.replace(caller, result.fileId, result.extractor, result.chunks)
    },
  }
}

/**
 * Runs Track C's `extract_file` tasks (C1.2) on the queue, as the user who queued the task
 * (recorded by the queue port under `CALLER_KEY`) and with the job's abort signal.
 */
export function registerExtractFileJob(queue: Pick<Queue, 'handle'>, ports: Pick<AiPorts, 'files' | 'chunks'>): void {
  const sink = chunksSink(ports.chunks)
  queue.handle(EXTRACT_FILE_TASK, async (job) => {
    const payload = (job.payload ?? {}) as Record<string, unknown>
    const caller = payload[CALLER_KEY] as { id?: unknown } | undefined
    if (!caller || typeof caller.id !== 'string') throw new Error(`${EXTRACT_FILE_TASK} job ${job.id} has no caller`)
    await handleExtractFile({ caller: { id: caller.id }, payload, signal: job.signal }, { files: ports.files, sink })
  })
}
