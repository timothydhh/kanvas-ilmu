import type { Op } from '../../../../src/shared/ops'
import { jsonText, ModelError, type ModelAdapter, type ModelUsage, type StreamEnd, type StructuredRequest } from '../model'
import { MAX_STREAM_BOXES, readBoxes, type Box, type BoxMap, type ReadBoxesEnd } from './boxes'
import { placeBoxes, type PlaceBoxesOptions, type PlacedBoxes } from './placeBoxes'

export interface StreamedMap extends PlacedBoxes {
  usage: ModelUsage
  /** False when the model's answer was cut off, so later boxes may be missing. */
  complete: boolean
  /** The boxes that passed the schema, as the model wrote them, for the outline cache. */
  boxes: Box[]
  /** Boxes left out for their shape or for the box limit, and checks left out for their shape. */
  leftOut: number
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * C1.5 (PRD §8.3 step 6): asks the model for a map and yields each box's ops as soon as that box has arrived,
 * been repaired and been placed, so the map builds in front of the user.
 * Throws ModelError('invalid_output') when no new node came out of it, saying why; nothing was yielded then,
 * so the caller can retry. A provider error mid-stream is thrown as is: the ops already yielded stay valid (C-3).
 */
export async function* streamMap(model: ModelAdapter, request: StructuredRequest<BoxMap>, o: PlaceBoxesOptions): AsyncGenerator<Op[], StreamedMap, void> {
  let end: StreamEnd | undefined
  let read: ReadBoxesEnd | undefined
  const text = capture(jsonText(model, request), (v) => (end = v))
  const boxes: Box[] = []
  const placed = yield* placeBoxes(keep(capture(readBoxes(text), (v) => (read = v)), boxes), o)
  // Both are set: placeBoxes reads the boxes to their end, which reads the text to its end.
  const { usage, complete } = end!
  const { invalid, overLimit, invalidChecks } = read!

  if (!placed.nodes) {
    const empty = !complete ? 'The answer was cut off before its first box ended.' : invalid ? 'No box was in the requested shape.' : 'The answer had no boxes.'
    const why = boxes.length ? ['No new nodes were left after cleaning.', ...placed.warnings] : [empty]
    throw new ModelError('invalid_output', why.join(' '), false, usage)
  }
  const warnings = [...placed.warnings]
  if (invalid) warnings.push(`Left out ${plural(invalid, 'box', 'boxes')} the model wrote in the wrong shape.`)
  if (overLimit) warnings.push(`Left out ${plural(overLimit, 'box', 'boxes')} past the ${MAX_STREAM_BOXES}-box limit.`)
  if (invalidChecks) warnings.push(`Left out ${plural(invalidChecks, 'check', 'checks')} on the material that the model wrote in the wrong shape.`)
  if (!complete) warnings.push("The model's answer was cut off, so the map may be missing its last boxes.")
  // A box kept without a broken check isn't the whole answer, so it isn't cached either.
  return { ...placed, warnings, usage, complete, boxes, leftOut: invalid + overLimit + invalidChecks }
}

/** Passes the boxes through, keeping each in `into`. */
async function* keep(boxes: AsyncIterable<Box>, into: Box[]): AsyncGenerator<Box, void, void> {
  for await (const box of boxes) {
    into.push(box)
    yield box
  }
}

/** Passes a generator's values through and hands its return value to `done`. */
export async function* capture<T, R>(gen: AsyncGenerator<T, R, void>, done: (value: R) => void): AsyncGenerator<T, void, void> {
  done(yield* gen)
}
