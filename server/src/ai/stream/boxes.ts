import { z } from 'zod'
import { DRAFT_EDGE_LABELS, key, MAX_DRAFT_NODES, pages, takeaway, title } from '../draft'
import { JsonItems } from './jsonItems'

/** Most boxes one streamed map may add; later ones are left out. */
export const MAX_STREAM_BOXES = 20

const link = z.strictObject({ to: key, label: z.enum(DRAFT_EDGE_LABELS) })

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
        // Described before .optional(): a description on the wrapper is lost when the schema is sent.
        parent: key.describe('Key of the node this one is a part of, usually in the same box.').optional(),
        links: z.array(link).max(4).describe('Links from this node to other nodes in any box, by key.').optional(),
      }),
    )
    .min(1)
    .max(MAX_DRAFT_NODES),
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
}

/** Turns the model's JSON text into checked boxes, each as soon as it closes. A bad box is skipped, not fatal. */
export async function* readBoxes(text: AsyncIterable<string>): AsyncGenerator<Box, ReadBoxesEnd, void> {
  const items = new JsonItems()
  const end: ReadBoxesEnd = { invalid: 0, overLimit: 0 }
  let read = 0
  for await (const chunk of text) {
    for (const item of items.push(chunk)) {
      if (item.field !== 'boxes') continue
      const parsed = 'value' in item ? BoxSchema.safeParse(item.value) : null
      if (!parsed?.success) end.invalid++
      else if (read >= MAX_STREAM_BOXES) end.overLimit++
      else {
        read++
        yield parsed.data
      }
    }
  }
  return end
}
