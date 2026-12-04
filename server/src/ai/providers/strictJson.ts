import { toStrictJsonSchema } from 'openai/lib/transform'
import { z } from 'zod'

type JsonSchema = Record<string, unknown>

const converted = new WeakMap<z.ZodType, JsonSchema>()

/**
 * A Zod schema as the JSON Schema strict structured output takes. Strict mode wants every property required,
 * so an optional one becomes "this or null": the model writes null for a field it leaves out, and
 * `DropNullMembers` takes those out again before anything reads the output. None of our model schemas use null
 * as a value of its own, so nothing is lost. The SDK's own strict check runs last and throws on anything else
 * the API would refuse.
 */
export function strictJsonSchema(schema: z.ZodType): JsonSchema {
  let json = converted.get(schema)
  if (!json) {
    json = toStrictJsonSchema(nullableOptionals(z.toJSONSchema(schema, { target: 'draft-7' }) as JsonSchema) as never) as JsonSchema
    converted.set(schema, json)
  }
  return json
}

function nullableOptionals(schema: JsonSchema): JsonSchema {
  const properties = schema.properties as Record<string, JsonSchema> | undefined
  if (properties) {
    const required = new Set((schema.required as string[] | undefined) ?? [])
    for (const [key, value] of Object.entries(properties)) {
      const inner = nullableOptionals(value)
      properties[key] = required.has(key) ? inner : { anyOf: [inner, { type: 'null' }] }
    }
  }
  for (const key of ['items', 'additionalProperties']) {
    const child = schema[key]
    if (child && typeof child === 'object' && !Array.isArray(child)) nullableOptionals(child as JsonSchema)
  }
  for (const key of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) {
    const list = schema[key]
    if (Array.isArray(list)) for (const child of list) nullableOptionals(child as JsonSchema)
  }
  for (const key of ['definitions', '$defs']) {
    const map = schema[key]
    if (map && typeof map === 'object') for (const child of Object.values(map)) nullableOptionals(child as JsonSchema)
  }
  return schema
}

type Frame = { kind: 'object'; state: 'key' | 'inKey' | 'colon' | 'value' | 'null' | 'after'; held: string; members: number } | { kind: 'array'; state: 'value' | 'after'; items: number }

const SPACE = /\s/
const LITERAL = /[^\s,\]}]/

/**
 * Takes the object members whose value is null out of JSON text as it arrives, so output written for a strict
 * schema reads as if the optional fields were left out. A member is held back only until its value starts.
 * Whitespace between tokens is dropped; nulls inside arrays stay.
 */
export class DropNullMembers {
  private readonly stack: Frame[] = []
  private mode: 'tokens' | 'string' | 'literal' = 'tokens'
  private escaped = false
  private done = false
  private out = ''

  push(chunk: string): string {
    this.out = ''
    for (const ch of chunk) {
      if (this.done) break
      this.read(ch)
    }
    return this.out
  }

  private read(ch: string): void {
    const top = this.stack[this.stack.length - 1]
    if (this.mode === 'string') {
      const key = top?.kind === 'object' && top.state === 'inKey'
      if (key) top.held += ch
      else this.out += ch
      if (this.escaped) this.escaped = false
      else if (ch === '\\') this.escaped = true
      else if (ch === '"') {
        this.mode = 'tokens'
        if (key) top.state = 'colon'
      }
      return
    }
    if (this.mode === 'literal') {
      if (LITERAL.test(ch)) {
        this.out += ch
        return
      }
      this.mode = 'tokens'
    }
    if (!top) {
      if (ch === '{') this.open('{')
      return
    }
    if (top.kind === 'array') {
      if (top.state === 'value') {
        if (SPACE.test(ch)) return
        if (ch === ']') return this.close()
        this.out += top.items++ ? ',' : ''
        top.state = 'after'
        return this.startValue(ch)
      }
      if (ch === ',') top.state = 'value'
      else if (ch === ']') this.close()
      return
    }
    switch (top.state) {
      case 'key':
        if (ch === '"') {
          top.state = 'inKey'
          top.held = '"'
          this.mode = 'string'
        } else if (ch === '}') this.close()
        return
      case 'colon':
        if (ch === ':') {
          top.held += ':'
          top.state = 'value'
        }
        return
      case 'value':
        if (SPACE.test(ch)) return
        if (ch === 'n') {
          top.state = 'null'
          return
        }
        this.out += (top.members++ ? ',' : '') + top.held
        top.held = ''
        top.state = 'after'
        return this.startValue(ch)
      case 'null':
        if (LITERAL.test(ch)) return
        // The member was `"key": null`: drop it, and read what ended it as usual.
        top.held = ''
        top.state = 'after'
        return this.read(ch)
      case 'after':
        if (ch === ',') top.state = 'key'
        else if (ch === '}') this.close()
        return
      case 'inKey':
        return
    }
  }

  private startValue(ch: string): void {
    if (ch === '"') {
      this.out += ch
      this.mode = 'string'
    } else if (ch === '{' || ch === '[') this.open(ch)
    else {
      this.out += ch
      this.mode = 'literal'
    }
  }

  private open(ch: '{' | '['): void {
    this.out += ch
    this.stack.push(ch === '{' ? { kind: 'object', state: 'key', held: '', members: 0 } : { kind: 'array', state: 'value', items: 0 })
  }

  private close(): void {
    const frame = this.stack.pop()!
    this.out += frame.kind === 'object' ? '}' : ']'
    if (!this.stack.length) this.done = true
  }
}
