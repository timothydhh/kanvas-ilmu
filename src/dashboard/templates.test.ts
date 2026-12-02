import { describe, expect, it } from 'vitest'
import { t } from '../i18n'
import { checkBatch } from '../shared/ops'
import type { ApiError, KanvasApi } from '../shared/api'
import type { OpBatch } from '../shared/ops'
import { applyTemplate, TEMPLATES, templateBatch, templatesFor } from './templates'

let n = 0
const newId = (p: string) => `${p}_${++n}`

describe('templates', () => {
  it.each(TEMPLATES.map((x) => [x.id, x] as const))('%s builds a valid batch for an empty board', (_id, tpl) => {
    const batch = templateBatch(tpl, 'board1', 'user1', newId, t)
    const res = checkBatch({ clusters: [], nodes: [], edges: [] }, batch)
    expect(res.errors).toEqual([])
    expect(res.ok && res.result.nodes.length).toBe(tpl.boxes.reduce((s, b) => s + b.nodes.length, 0))
    expect(res.ok && res.result.edges.length).toBe(tpl.links.length)
  })
  it('uses translated titles, never raw keys', () => {
    for (const tpl of TEMPLATES) {
      const text = JSON.stringify(templateBatch(tpl, 'b', 'u', newId, t).ops)
      expect(text).not.toMatch(/template\./)
    }
  })
  it('offers templates per project type', () => {
    expect(templatesFor('study').map((x) => x.id)).toEqual(['study-guide'])
    expect(templatesFor('project').map((x) => x.id)).toEqual(['sprint'])
  })
})

describe('applyTemplate', () => {
  const batch = templateBatch(TEMPLATES[0], 'board1', 'user1', newId, t)
  const err = (retryable: boolean): ApiError => ({ kind: 'api_error', code: retryable ? 'offline' : 'forbidden', message: 'x', retryable })
  const fakeApi = (results: (ApiError | null)[]) => {
    const sent: OpBatch[] = []
    const api = { boards: { submitOps: async (b: OpBatch) => { sent.push(b); const r = results[sent.length - 1]; if (r) throw r; return { version: 1, duplicate: false } } } } as unknown as KanvasApi
    return { api, sent }
  }
  const noWait = async () => {}

  it('saves on the first try', async () => {
    const { api, sent } = fakeApi([null])
    expect(await applyTemplate(api, batch, noWait)).toBe(true)
    expect(sent).toHaveLength(1)
  })
  it('retries a retryable failure once, with the same batch id (so it is safe)', async () => {
    const { api, sent } = fakeApi([err(true), null])
    expect(await applyTemplate(api, batch, noWait)).toBe(true)
    expect(sent.map((b) => b.batchId)).toEqual([batch.batchId, batch.batchId])
  })
  it('does not retry a failure that retrying cannot fix', async () => {
    const { api, sent } = fakeApi([err(false)])
    expect(await applyTemplate(api, batch, noWait)).toBe(false)
    expect(sent).toHaveLength(1)
  })
  it('gives up after one retry', async () => {
    const { api, sent } = fakeApi([err(true), err(true), null])
    expect(await applyTemplate(api, batch, noWait)).toBe(false)
    expect(sent).toHaveLength(2)
  })
})
