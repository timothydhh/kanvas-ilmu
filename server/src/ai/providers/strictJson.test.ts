import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ExpandDraftSchema, ExpandMaterialDraftSchema } from '../draft'
import { friendTurnSchema, FriendTurnSchema } from '../friend/prompt'
import { BoxMapSchema } from '../stream/boxes'
import { TermAnswerSchema } from '../term/prompt'
import { DropNullMembers, strictJsonSchema } from './strictJson'

/** Object members whose value is null, removed at every depth. The reference for DropNullMembers. */
function withoutNullMembers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNullMembers)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => (v === null ? [] : [[k, withoutNullMembers(v)]])))
  }
  return value
}

/** Feeds `text` in pieces of `size` characters and joins what comes out. */
function through(text: string, size: number): string {
  const drop = new DropNullMembers()
  let out = ''
  for (let i = 0; i < text.length; i += size) out += drop.push(text.slice(i, i + size))
  return out
}

describe('strictJsonSchema', () => {
  it('makes every property required, an optional one as "this or null"', () => {
    const json = strictJsonSchema(z.strictObject({ title: z.string(), note: z.string().optional(), tags: z.array(z.strictObject({ name: z.string().optional() })) }))
    expect(json.required).toEqual(['title', 'note', 'tags'])
    expect(json.additionalProperties).toBe(false)
    const props = json.properties as Record<string, Record<string, unknown>>
    expect(props.title).toEqual({ type: 'string' })
    expect(props.note).toEqual({ anyOf: [{ type: 'string' }, { type: 'null' }] })
    expect((props.tags.items as Record<string, unknown>).required).toEqual(['name'])
  })

  it('converts every schema we send a model, past the SDK\'s strict check', () => {
    const friendTurns = [
      friendTurnSchema({ clarify: false, file: null, merge: true }),
      friendTurnSchema({ clarify: true, file: 'readable', merge: false }),
      friendTurnSchema({ clarify: true, file: 'unreadable', merge: false }),
    ]
    for (const schema of [BoxMapSchema, ExpandDraftSchema, ExpandMaterialDraftSchema, FriendTurnSchema, ...friendTurns, TermAnswerSchema]) {
      expect(() => strictJsonSchema(schema)).not.toThrow()
    }
  })
})

describe('DropNullMembers', () => {
  const output = {
    boxes: [
      { key: 'b1', name: 'Cells, "the basics" {null}', nodes: [{ key: 'k1', title: 'null', takeaway: null, pages: [1, null, 2], parent: null }] },
      { key: 'b2', name: 'Energy\\Work', nodes: [{ key: 'k2', title: 'ATP', takeaway: 'Made in \u{1F50B} mitochondria', pages: null, links: [] }] },
    ],
    note: null,
  }
  const expected = withoutNullMembers(output)

  it('removes null members at any depth and keeps everything else, however the text is split', () => {
    for (const text of [JSON.stringify(output), JSON.stringify(output, null, 2)]) {
      for (const size of [1, 2, 3, 7, 64, text.length]) expect(JSON.parse(through(text, size))).toEqual(expected)
    }
  })

  it('handles a null first, last, alone and as the only member', () => {
    for (const text of ['{"a":null,"b":1}', '{"a":1,"b":null}', '{"a":null}', '{ "a" : null , "b" : { "c" : null } }']) {
      expect(JSON.parse(through(text, 1))).toEqual(withoutNullMembers(JSON.parse(text)))
    }
  })

  it('holds a member back only until its value starts', () => {
    const drop = new DropNullMembers()
    expect(drop.push('{"boxes":[{"key":')).toBe('{"boxes":[{')
    expect(drop.push('"b1","note":nu')).toBe('"key":"b1"')
    expect(drop.push('ll,"name":"N')).toBe(',"name":"N')
  })
})
