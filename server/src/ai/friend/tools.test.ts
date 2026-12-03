import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { demoBoard } from '../../../../src/shared/fixtures/demoBoard'
import { fisikaBoard } from '../eval/fisikaBoard'
import { runSearchBoard, SearchBoardInputSchema, searchBoardTool } from './tools'

describe('search_board tool definition', () => {
  it('has a name, a description and a strict input schema adapters can turn into JSON Schema', () => {
    expect(searchBoardTool.name).toBe('search_board')
    expect(searchBoardTool.description.length).toBeGreaterThan(50)
    expect(z.toJSONSchema(searchBoardTool.inputSchema)).toMatchObject({
      type: 'object',
      required: ['query'],
      additionalProperties: false,
      properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 10 }, kinds: { type: 'array' } },
    })
  })

  it('accepts a query with optional limit and kinds', () => {
    expect(SearchBoardInputSchema.parse({ query: ' attention ' })).toEqual({ query: 'attention' })
    expect(SearchBoardInputSchema.safeParse({ query: 'x', limit: 3, kinds: ['node', 'cluster'] }).success).toBe(true)
  })

  it.each([
    ['no query', {}],
    ['an empty query', { query: '   ' }],
    ['a query that is too long', { query: 'x'.repeat(501) }],
    ['a non-string query', { query: 42 }],
    ['a limit of 0', { query: 'x', limit: 0 }],
    ['a limit above 10', { query: 'x', limit: 11 }],
    ['a fractional limit', { query: 'x', limit: 2.5 }],
    ['an unknown kind', { query: 'x', kinds: ['edge'] }],
    ['an empty kinds list', { query: 'x', kinds: [] }],
    ['an unknown key', { query: 'x', boardId: 'b1' }],
    ['not an object', 'attention'],
  ])('rejects %s', (_, input) => {
    expect(SearchBoardInputSchema.safeParse(input).success).toBe(false)
  })
})

describe('runSearchBoard', () => {
  it('returns bad input as an error for the model instead of throwing', () => {
    const r = runSearchBoard(demoBoard, { query: '', limit: 99 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/^Invalid search_board input: query: .*; limit: /)
  })

  it('returns compact ranked matches with box names, and the action to send', () => {
    const r = runSearchBoard(demoBoard, { query: 'attention', limit: 2 })
    expect(r).toEqual({
      ok: true,
      action: { kind: 'focus', target: { nodeId: 'n8' } },
      output: {
        status: 'found',
        action: { kind: 'focus', target: { nodeId: 'n8' } },
        matches: [
          { kind: 'node', id: 'n8', title: 'Attention', box: '3. Models & Architecture', score: 1, in: ['title', 'content'] },
          { kind: 'node', id: 'n9', title: 'Transformer', box: '3. Models & Architecture', score: expect.any(Number), in: ['takeaway', 'content'] },
        ],
      },
    })
    // Small enough to hand back to the model on every call.
    if (r.ok) expect(JSON.stringify(r.output).length).toBeLessThan(500)
  })

  it('limits results to the kinds asked for', () => {
    // Without the box itself, the nodes inside the Evaluation box match through its name, equally.
    const r = runSearchBoard(demoBoard, { query: 'evaluation', kinds: ['node'] })
    expect(r.ok && r.output.matches.map((m) => [m.kind, m.id, m.in])).toEqual([
      ['node', 'n10', ['box']],
      ['node', 'n11', ['box']],
      ['node', 'n12', ['box']],
    ])
    expect(r.ok && r.output.action).toEqual({ kind: 'highlight', nodeIds: ['n10', 'n11', 'n12'] })
  })

  it('lists the path nodes in order for a path request', () => {
    const r = runSearchBoard(fisikaBoard, { query: 'urutan dari model atom bohr sampai konfigurasi elektron' })
    expect(r.ok && r.output).toMatchObject({
      status: 'path',
      connected: true,
      path: [
        { id: 'f10', title: 'Model Atom Bohr' },
        { id: 'f11', title: 'Bilangan Kuantum' },
        { id: 'f12', title: 'Prinsip Larangan Pauli' },
        { id: 'f13', title: 'Konfigurasi Elektron' },
      ],
      action: { kind: 'highlight', nodeIds: ['f10', 'f11', 'f12', 'f13'], ordered: true },
    })
  })

  it('says what it looked for when nothing matches', () => {
    const r = runSearchBoard(demoBoard, { query: 'where is photosynthesis?' })
    expect(r).toEqual({ ok: true, action: null, output: { status: 'not_found', action: null, matches: [], terms: ['photosynthesis'] } })
  })

  it('offers chips when several matches are close', () => {
    const r = runSearchBoard(fisikaBoard, { query: 'gelombang' })
    expect(r.ok && r.output.status).toBe('several')
    expect(r.ok && r.output.choices?.map((c) => c.id)).toEqual(['f6', 'f3'])
  })
})
