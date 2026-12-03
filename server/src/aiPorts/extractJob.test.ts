import { describe, expect, it } from 'vitest'
import type { AiCaller, AiFile, FileChunk } from '../ai/ports'
import { EXTRACT_FILE_TASK } from '../ai/extract/task'
import type { Handler } from '../queue/queue'
import { registerExtractFileJob } from './extractJob'
import { CALLER_KEY } from './pgPorts'

function setup(file: AiFile) {
  const handlers = new Map<string, Handler>()
  const queue = { handle: (kind: string, fn: Handler) => void handlers.set(kind, fn) }
  const reads: AiCaller[] = []
  const saved: { caller: AiCaller; fileId: string; version: string; chunks: FileChunk[] }[] = []
  registerExtractFileJob(queue, {
    files: { get: async (caller: AiCaller) => (reads.push(caller), file) } as never,
    chunks: {
      replace: async (caller, fileId, version, chunks) => void saved.push({ caller, fileId, version, chunks }),
      list: async () => null,
    },
  })
  const run = (payload: unknown) =>
    handlers.get(EXTRACT_FILE_TASK)!({ id: 'j1', kind: EXTRACT_FILE_TASK, payload, attempt: 1, signal: new AbortController().signal })
  return { run, reads, saved }
}

const textFile: AiFile = {
  id: 'f1', name: 'notes.txt', mimeType: 'text/plain', sizeBytes: 11, pageCount: null,
  bytes: new TextEncoder().encode('hello world'),
}

describe('extract_file job', () => {
  it('reads the file as the queuing user and stores its chunks', async () => {
    const { run, reads, saved } = setup(textFile)
    await run({ fileId: 'f1', [CALLER_KEY]: { id: 'u1' } })
    expect(reads).toEqual([{ id: 'u1' }])
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ caller: { id: 'u1' }, fileId: 'f1' })
    expect(saved[0].chunks.map((c) => c.text).join('')).toContain('hello world')
  })

  it('stores nothing for a file that can never be read', async () => {
    const { run, saved } = setup({ ...textFile, name: 'x.bin', mimeType: 'application/octet-stream' })
    await run({ fileId: 'f1', [CALLER_KEY]: { id: 'u1' } })
    expect(saved).toEqual([])
  })

  it('refuses a job with no recorded caller', async () => {
    const { run, reads } = setup(textFile)
    await expect(run({ fileId: 'f1' })).rejects.toThrow(/no caller/)
    expect(reads).toEqual([])
  })
})
