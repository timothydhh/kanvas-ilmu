/** An element of a top-level array, read whole. `error` is set when its text was not valid JSON. */
export type JsonItem = { field: string; value: unknown } | { field: string; error: string }

/**
 * Reads JSON that is still arriving, such as `{"boxes":[{...},{...`, and returns each object or array
 * element of a top-level array as soon as its closing bracket arrives (C1.5).
 * Other values, and elements that are plain strings or numbers, are skipped.
 */
export class JsonItems {
  // Open brackets, outermost first: '{' or '['.
  private readonly stack: string[] = []
  private inString = false
  private escaped = false
  // The last string read directly inside the root object: the key of the value that follows.
  private lastKey = ''
  private keyText: string | null = null
  // The top-level array being read, and the text of its current element.
  private field: string | null = null
  private item: string | null = null

  push(chunk: string): JsonItem[] {
    const out: JsonItem[] = []
    for (const ch of chunk) {
      if (this.item !== null) this.item += ch
      if (this.inString) {
        if (this.escaped) this.escaped = false
        else if (ch === '\\') this.escaped = true
        else if (ch === '"') this.closeString()
        if (this.keyText !== null && this.inString) this.keyText += ch
        continue
      }
      if (ch === '"') {
        this.inString = true
        if (this.stack.length === 1 && this.stack[0] === '{') this.keyText = ''
      } else if (ch === '{' || ch === '[') {
        if (this.stack.length === 2 && this.field !== null && this.item === null) this.item = ch
        if (this.stack.length === 1 && this.stack[0] === '{' && ch === '[') this.field = this.lastKey
        this.stack.push(ch)
      } else if (ch === '}' || ch === ']') {
        this.stack.pop()
        if (this.stack.length === 2 && this.item !== null) {
          out.push(this.parse(this.field!, this.item))
          this.item = null
        }
        if (this.stack.length === 1) this.field = null
      }
    }
    return out
  }

  private closeString() {
    this.inString = false
    if (this.keyText === null) return
    try {
      this.lastKey = JSON.parse(`"${this.keyText}"`) as string
    } catch {
      this.lastKey = this.keyText
    }
    this.keyText = null
  }

  private parse(field: string, text: string): JsonItem {
    try {
      return { field, value: JSON.parse(text) as unknown }
    } catch (err) {
      return { field, error: err instanceof Error ? err.message : String(err) }
    }
  }
}
