import { describe, expect, it } from 'vitest'
import { AiJobRequestSchema } from './jobSchema'

const base = { boardId: 'b1', baseVersion: 0 }
const parse = (body: unknown) => AiJobRequestSchema.safeParse(body)

describe('AiJobRequestSchema: NUL characters', () => {
  it('drops NUL from every free-text field, so the request can be stored', () => {
    const cases: [unknown, (data: never) => unknown, string][] = [
      [{ ...base, kind: 'generate_map', input: { kind: 'text', text: 'Byte\u0000-Pair' } }, (d: { input: { text: string } }) => d.input.text, 'Byte-Pair'],
      [{ ...base, kind: 'generate_map', input: { kind: 'topic', topic: '\u0000Tokens' } }, (d: { input: { topic: string } }) => d.input.topic, 'Tokens'],
      [{ ...base, kind: 'expand_node', nodeId: 'n1', mode: 'deeper', selection: 'B\u0000PE' }, (d: { selection: string }) => d.selection, 'BPE'],
      [{ ...base, kind: 'import_markdown', markdown: '# A\u0000\n- b' }, (d: { markdown: string }) => d.markdown, '# A\n- b'],
      [{ ...base, kind: 'chat', conversationId: null, message: 'Hi\u0000 there' }, (d: { message: string }) => d.message, 'Hi there'],
      [{ ...base, kind: 'expand_node', nodeId: 'n1', mode: 'deeper', model: { provider: 'anthropic', model: 'claude\u0000' } }, (d: { model: { model: string } }) => d.model.model, 'claude'],
    ]
    for (const [body, pick, want] of cases) {
      const res = parse(body)
      expect(res.success).toBe(true)
      expect(pick(res.data as never)).toBe(want)
    }
  })

  it('rejects text that is nothing but NUL and spaces', () => {
    expect(parse({ ...base, kind: 'chat', conversationId: null, message: '\u0000 \u0000' }).success).toBe(false)
    expect(parse({ ...base, kind: 'generate_map', input: { kind: 'topic', topic: '\u0000' } }).success).toBe(false)
  })

  it('still rejects a field of the wrong type', () => {
    expect(parse({ ...base, kind: 'chat', conversationId: null, message: 42 }).success).toBe(false)
  })
})
