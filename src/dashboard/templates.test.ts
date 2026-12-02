import { describe, expect, it } from 'vitest'
import { t } from '../i18n'
import { checkBatch } from '../shared/ops'
import { TEMPLATES, templateBatch, templatesFor } from './templates'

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
