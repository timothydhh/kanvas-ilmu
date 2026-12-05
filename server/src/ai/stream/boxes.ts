import { z } from 'zod'
import { CheckSchema, DRAFT_EDGE_LABELS, key, MAX_CHECKS, MAX_DRAFT_NODES, pages, takeaway, title } from '../draft'
import { JsonItems } from './jsonItems'

/** Most boxes one streamed map may add; later ones are left out. */
export const MAX_STREAM_BOXES = 20

const link = z.strictObject({ to: key, label: z.enum(DRAFT_EDGE_LABELS) })

// The check schema lives in draft.ts, so expand can use it too without an import cycle.
export { CHECK_CASES, CheckSchema, MAX_CHECKS, type Check, type CheckCase } from '../draft'

/**
 * One box of a streamed map (C1.5), written whole before the next. Each node carries its own links, so every
 * link inside a box is known when the box closes and the box can be laid out once, for good.
 */
export const BoxSchema = z.strictObject({
  key,
  name: title,
  nodes: z
    .array(
      z.strictObject({
        key,
        title,
        takeaway: takeaway.optional(),
        pages: pages.optional(),
        general: z.boolean().describe('True when the node is general knowledge you added to fill a gap, not taken from the material.').optional(),
        // Described before .optional(): a description on the wrapper is lost when the schema is sent.
        parent: key.describe('Key of the node this one is a part of, usually in the same box.').optional(),
        links: z.array(link).max(4).describe('Links from this node to other nodes in any box, by key.').optional(),
      }),
    )
    .min(1)
    .max(MAX_DRAFT_NODES),
  checks: z.array(CheckSchema).max(MAX_CHECKS).describe('Points in this box where the material may be wrong or disputed. Usually none.').optional(),
})
export type Box = z.infer<typeof BoxSchema>
export type BoxNode = Box['nodes'][number]

/** What the model returns for a streamed map. */
export const BoxMapSchema = z.strictObject({
  boxes: z.array(BoxSchema).min(1).max(MAX_STREAM_BOXES).describe('In reading order. Write each box with all its nodes before starting the next.'),
})
export type BoxMap = z.infer<typeof BoxMapSchema>

/** Boxes that missed the schema or came past the limit, so the stream can say what was left out. */
export interface ReadBoxesEnd {
  invalid: number
  overLimit: number
  /** Checks that missed the schema, or the box's limit. Their box is kept without them. */
  invalidChecks: number
}

/** Turns the model's JSON text into checked boxes, each as soon as it closes. A bad box is skipped, not fatal. */
export async function* readBoxes(text: AsyncIterable<string>): AsyncGenerator<Box, ReadBoxesEnd, void> {
  const items = new JsonItems()
  const end: ReadBoxesEnd = { invalid: 0, overLimit: 0, invalidChecks: 0 }
  let read = 0
  for await (const chunk of text) {
    for (const item of items.push(chunk)) {
      if (item.field !== 'boxes') continue
      const parsed = 'value' in item ? parseBox(item.value) : null
      if (!parsed) end.invalid++
      else if (read >= MAX_STREAM_BOXES) end.overLimit++
      else {
        read++
        end.invalidChecks += parsed.invalidChecks
        yield parsed.box
      }
    }
  }
  return end
}

/** A check in the wrong shape costs only itself, never the box and its nodes. */
function parseBox(value: unknown): { box: Box; invalidChecks: number } | null {
  const whole = BoxSchema.safeParse(value)
  if (whole.success) return { box: whole.data, invalidChecks: 0 }
  if (typeof value !== 'object' || value === null || !('checks' in value)) return null
  const { checks, ...rest } = value as Record<string, unknown>
  const box = BoxSchema.safeParse(rest)
  if (!box.success) return null
  const list: unknown[] = Array.isArray(checks) ? checks : [checks]
  // Checks past the box's limit miss the schema too, so the box still parses when it is read back from the cache.
  const kept = list
    .flatMap((c) => {
      const parsed = CheckSchema.safeParse(c)
      return parsed.success ? [parsed.data] : []
    })
    .slice(0, MAX_CHECKS)
  return { box: kept.length ? { ...box.data, checks: kept } : box.data, invalidChecks: list.length - kept.length }
}
