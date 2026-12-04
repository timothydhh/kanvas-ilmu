import { describe, expect, it } from 'vitest'
import { HttpError } from '../../errors'
import { MemoryAiPorts } from '../memoryPorts'
import type { AiCaller } from '../ports'
import { CHUNK_MAX } from './chunk'
import { EXTRACTOR_VERSION } from './index'
import { EXTRACT_FILE_TASK, enqueueExtractFile, handleExtractFile, type ChunkSink, type ExtractFileResult } from './task'
import { makePdf, makePptx, MIME } from './testFiles'
import { jpeg } from '../vision/testImages'

const owner: AiCaller = { id: 'u-owner' }

class MemorySink implements ChunkSink {
  readonly saved = new Map<string, ExtractFileResult>()
  async save(_caller: AiCaller, result: ExtractFileResult) {
    this.saved.set(result.fileId, structuredClone(result))
  }
}

function setup() {
  const ports = new MemoryAiPorts()
  const sink = new MemorySink()
  return { ports, sink, deps: { files: ports.files, sink } }
}

/** What a queue worker would hand the handler for the oldest queued task. */
function nextTask(ports: MemoryAiPorts) {
  const task = ports.tasks()[0]
  return { caller: { id: task.userId }, payload: task.payload }
}

describe('extract_file task', () => {
  it('extracts a 50-page PDF in the background into chunks that keep their page numbers', async () => {
    const { ports, sink, deps } = setup()
    // Page n says its own number in every line, so a chunk on the wrong page would show.
    const pages = Array.from({ length: 50 }, (_, i) => Array.from({ length: 40 }, (_, line) => `Page ${i + 1} line ${line + 1}: the cell cycle has phases.`))
    ports.addFile({ id: 'f-pdf', name: 'lecture.pdf', mimeType: MIME.pdf, bytes: makePdf(pages), readers: [owner.id] })

    await enqueueExtractFile(ports.queue, owner, 'f-pdf')
    expect(ports.tasks()).toMatchObject([{ kind: EXTRACT_FILE_TASK, payload: { fileId: 'f-pdf' }, dedupeKey: 'f-pdf', userId: owner.id }])

    const result = await handleExtractFile(nextTask(ports), deps)
    if (result.status !== 'done') throw new Error(result.message)
    expect(result).toMatchObject({ fileId: 'f-pdf', extractor: EXTRACTOR_VERSION, pageCount: 50, truncated: false })
    expect(new Set(result.chunks.map((c) => c.page))).toEqual(new Set(pages.map((_, i) => i + 1)))
    for (const chunk of result.chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(CHUNK_MAX)
      const numbers = new Set([...chunk.text.matchAll(/Page (\d+) line/g)].map((m) => Number(m[1])))
      expect(numbers).toEqual(new Set([chunk.page]))
    }
    expect(result.chunks.map((c) => c.index)).toEqual(result.chunks.map((_, i) => i))
    expect(sink.saved.get('f-pdf')).toEqual(result)
  })

  it('queues one task per file while it is waiting', async () => {
    const { ports } = setup()
    const first = await enqueueExtractFile(ports.queue, owner, 'f1')
    const second = await enqueueExtractFile(ports.queue, owner, 'f1')
    expect(second).toEqual(first)
    expect(ports.tasks()).toHaveLength(1)
  })

  it('gives the same result when the task runs twice, and the sink keeps one copy', async () => {
    const { ports, sink, deps } = setup()
    ports.addFile({ id: 'f-deck', name: 'deck.pptx', mimeType: MIME.pptx, bytes: makePptx([{ paragraphs: ['Intro'] }, { paragraphs: ['Mitosis'], notes: 'Draw it.' }]), readers: [owner.id] })
    const task = { caller: owner, payload: { fileId: 'f-deck' } }
    const once = await handleExtractFile(task, deps)
    const twice = await handleExtractFile(task, deps)
    expect(twice).toEqual(once)
    expect(once).toMatchObject({
      status: 'done',
      pageCount: 2,
      chunks: [
        { index: 0, page: 1, text: 'Intro' },
        { index: 1, page: 2, text: 'Mitosis\n\nSpeaker notes:\nDraw it.' },
      ],
    })
    expect(sink.saved.size).toBe(1)
  })

  it('saves a file that can never be read as failed instead of throwing, so the queue does not retry it', async () => {
    const { ports, sink, deps } = setup()
    ports.addFile({ id: 'f-img', name: 'board.png', mimeType: MIME.png, bytes: new Uint8Array([137, 80, 78, 71]), readers: [owner.id] })
    const result = await handleExtractFile({ caller: owner, payload: { fileId: 'f-img' } }, deps)
    expect(result).toEqual({ status: 'failed', fileId: 'f-img', extractor: EXTRACTOR_VERSION, reason: 'unsupported', message: 'board.png is an image. Its text is read by the AI when you make a map from it, not ahead of time.' })
    expect(sink.saved.get('f-img')).toEqual(result)
  })

  it('never reads a valid image: that needs a model call, so it stores no chunks and spends nothing (C2.4)', async () => {
    // The handler has no model to call: a map from the image reads it, the background task never does.
    const { ports, sink, deps } = setup()
    ports.addFile({ id: 'f-quiz', name: 'quiz.jpg', mimeType: 'image/jpeg', bytes: jpeg(1200, 900), readers: [owner.id] })
    const result = await handleExtractFile({ caller: owner, payload: { fileId: 'f-quiz' } }, deps)
    expect(result).toMatchObject({ status: 'failed', reason: 'unsupported' })
    expect(result).not.toHaveProperty('chunks')
    expect(sink.saved.get('f-quiz')).toEqual(result)
  })

  it('saves a file the files port refuses for good as failed, so the queue does not retry it', async () => {
    const { sink, deps } = setup()
    const refused = new HttpError('invalid_input', 'This upload failed. Upload the file again.', undefined, undefined, false)
    const files = { get: () => Promise.reject(refused) }
    const result = await handleExtractFile({ caller: owner, payload: { fileId: 'f-bad' } }, { ...deps, files })
    expect(result).toEqual({ status: 'failed', fileId: 'f-bad', extractor: EXTRACTOR_VERSION, reason: 'unreadable', message: 'This upload failed. Upload the file again.' })
    expect(sink.saved.get('f-bad')).toEqual(result)
  })

  it('throws, so the queue retries, while the file is still uploading', async () => {
    const { ports, sink, deps } = setup()
    ports.addFile({ id: 'f-up', name: 'lecture.pdf', mimeType: MIME.pdf, bytes: new Uint8Array(), status: 'uploading', readers: [owner.id] })
    const err = await handleExtractFile({ caller: owner, payload: { fileId: 'f-up' } }, deps).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(HttpError)
    expect(err).toMatchObject({ code: 'conflict' })
    expect(sink.saved.size).toBe(0)
  })

  it('reads the file with the access of the user who queued it', async () => {
    const { ports, deps } = setup()
    ports.addFile({ id: 'f-private', name: 'notes.txt', mimeType: MIME.txt, bytes: new TextEncoder().encode('Private'), readers: [owner.id] })
    await expect(handleExtractFile({ caller: { id: 'u-stranger' }, payload: { fileId: 'f-private' } }, deps)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('rejects a payload without a file id', async () => {
    const { deps } = setup()
    await expect(handleExtractFile({ caller: owner, payload: { file: 'f1' } }, deps)).rejects.toThrow('extract_file payload is invalid')
  })

  it('stops without saving when the queue gives the task up', async () => {
    const { ports, sink, deps } = setup()
    ports.addFile({ id: 'f-pdf', name: 'lecture.pdf', mimeType: MIME.pdf, bytes: makePdf([['One'], ['Two']]), readers: [owner.id] })
    const controller = new AbortController()
    controller.abort(new Error('lease lost'))
    await expect(handleExtractFile({ caller: owner, payload: { fileId: 'f-pdf' }, signal: controller.signal }, deps)).rejects.toThrow('lease lost')
    expect(sink.saved.size).toBe(0)
  })
})
