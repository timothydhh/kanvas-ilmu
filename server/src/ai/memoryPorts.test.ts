import { describe, expect, it } from 'vitest'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import { MemoryAiPorts } from './memoryPorts'
import { describePortsContract } from './ports.contract'

describePortsContract('MemoryAiPorts', async () => {
  // A stopped clock: every message ties on createdAt, like rows written in one transaction,
  // so the order tests can only pass on append order.
  const ports = new MemoryAiPorts(() => '2026-12-03T00:00:00.000Z')
  const owner = { id: 'u-owner' }
  const viewer = { id: 'u-viewer' }
  const readyFile = { id: 'f-ready', name: 'lecture-1.pdf', mimeType: 'application/pdf', pageCount: 2, bytes: new Uint8Array([37, 80, 68, 70]) }

  ports.addBoard('b1', { projectId: 'p1', snapshot: sampleBoard, version: 3, members: { [owner.id]: 'owner', [viewer.id]: 'viewer' } })
  ports.addFile({ ...readyFile, readers: [owner.id] })
  ports.addFile({ id: 'f-processing', name: 'slides.pptx', mimeType: 'application/vnd.ms-powerpoint', bytes: new Uint8Array(), status: 'processing', readers: [owner.id] })
  ports.setProviderKey(owner.id, 'anthropic', 'sk-test-owner')

  return {
    ports,
    owner,
    viewer,
    stranger: { id: 'u-stranger' },
    board: { id: 'b1', version: 3, snapshot: sampleBoard },
    projectId: 'p1',
    readyFile,
    processingFileId: 'f-processing',
    ownerAnthropicKey: 'sk-test-owner',
    readJob: async (id) => ports.job(id),
  }
})

describe('MemoryAiPorts: private progress (Friend FR7, FR9)', () => {
  it("gives each caller only their own mastery, and the tracking setting only once it is set", async () => {
    const ports = new MemoryAiPorts()
    ports.addBoard('b1', { projectId: 'p1', snapshot: sampleBoard, members: { ana: 'owner', bo: 'editor' } })
    ports.setProgress('b1', 'ana', 'n1', 'mastered')
    ports.setProgress('b1', 'ana', 'n2', 'learning')
    ports.setProgress('b1', 'bo', 'n1', 'review')

    expect(await ports.boards.get({ id: 'ana' }, 'b1')).toMatchObject({ progress: { n1: 'mastered', n2: 'learning' } })
    expect((await ports.boards.get({ id: 'bo' }, 'b1')).progress).toEqual({ n1: 'review' })
    expect(await ports.boards.get({ id: 'ana' }, 'b1')).not.toHaveProperty('progressTracking')

    ports.setProgressTracking('b1', 'ana', false)
    expect(await ports.boards.get({ id: 'ana' }, 'b1')).toMatchObject({ progressTracking: false })
    expect(await ports.boards.get({ id: 'bo' }, 'b1')).not.toHaveProperty('progressTracking')
  })
})
