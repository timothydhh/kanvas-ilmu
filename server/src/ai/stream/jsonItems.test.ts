import { describe, expect, it } from 'vitest'
import { JsonItems } from './jsonItems'

const doc = {
  title: 'Map [draft] {1}',
  boxes: [
    { key: 'b1', name: 'Tokens "and" \\ text', nodes: [{ key: 'n1', title: 'BPE ]}', links: [] }] },
    { key: 'b2', name: 'Models', nodes: [{ key: 'n2', title: 'Attention' }] },
  ],
  meta: { boxes: [{ key: 'not top level' }] },
  tags: ['a', 'b'],
  edges: [[1, 2]],
}

/** Feeds `text` in pieces of `size` characters and collects every item. */
function read(text: string, size: number) {
  const items = new JsonItems()
  const out = []
  for (let i = 0; i < text.length; i += size) out.push(...items.push(text.slice(i, i + size)))
  return out
}

describe('JsonItems', () => {
  it('returns each element of a top-level array once it closes, whatever the piece size', () => {
    const text = JSON.stringify(doc, null, 2)
    for (const size of [1, 3, 7, 64, text.length]) {
      expect(read(text, size)).toEqual([
        { field: 'boxes', value: doc.boxes[0] },
        { field: 'boxes', value: doc.boxes[1] },
        { field: 'edges', value: [1, 2] },
      ])
    }
  })

  it('returns an element before the rest of the document has arrived', () => {
    const items = new JsonItems()
    expect(items.push('{"boxes":[{"key":"b1","nodes":[{"key":"n1"}]}')).toEqual([{ field: 'boxes', value: { key: 'b1', nodes: [{ key: 'n1' }] } }])
    expect(items.push(',{"key":"b2"')).toEqual([])
  })

  it('reads keys with escapes', () => {
    expect(read('{"bo\\u0078es":[{"a":1}]}', 2)).toEqual([{ field: 'boxes', value: { a: 1 } }])
  })

  it('reports an element that is not valid JSON instead of throwing', () => {
    const [item] = read('{"boxes":[{"a":01}]}', 4)
    expect(item).toMatchObject({ field: 'boxes', error: expect.any(String) })
  })
})
