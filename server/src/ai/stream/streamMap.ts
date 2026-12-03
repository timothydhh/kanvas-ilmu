import type { Op } from '../../../../src/shared/ops'
import { jsonText, ModelError, type ModelAdapter, type ModelUsage, type StreamEnd, type StructuredRequest } from '../model'
import { MAX_STREAM_BOXES, readBoxes, type BoxMap, type ReadBoxesEnd } from './boxes'
import { placeBoxes, type PlaceBoxesOptions, type PlacedBoxes } from './placeBoxes'

export interface StreamedMap extends PlacedBoxes {
  usage: ModelUsage
  /** False when the model's answer was cut off, so later boxes may be missing. */
  complete: boolean
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * C1.5 (PRD §8.3 step 6): asks the model for a map and yields each box's ops as soon as that box has arrived,
 * been repaired and been placed, so the map builds in front of the user.
 * Throws ModelError('invalid_output') when no new node came out of it; nothing was yielded then, so the caller
 * can retry. A provider error mid-stream is thrown as is: the ops already yielded stay valid (C-3).
 */
export async function* streamMap(model: ModelAdapter, request: StructuredRequest<BoxMap>, o: PlaceBoxesOptions): AsyncGenerator<Op[], StreamedMap, void> {
  let end: StreamEnd | undefined
  let read: ReadBoxesEnd | undefined
  const text = capture(jsonText(model, request), (v) => (end = v))
  const boxes = capture(readBoxes(text), (v) => (read = v))
  const placed = yield* placeBoxes(boxes, o)
  // Both are set: placeBoxes reads the boxes to their end, which reads the text to its end.
  const { usage, complete } = end!
  const { invalid, overLimit } = read!

  if (!placed.nodes) throw new ModelError('invalid_output', 'The map had no usable new nodes.', false, usage)
  const warnings = [...placed.warnings]
  if (invalid) warnings.push(`Left out ${plural(invalid, 'box', 'boxes')} the model wrote in the wrong shape.`)
  if (overLimit) warnings.push(`Left out ${plural(overLimit, 'box', 'boxes')} past the ${MAX_STREAM_BOXES}-box limit.`)
  if (!complete) warnings.push("The model's answer was cut off, so the map may be missing its last boxes.")
  return { ...placed, warnings, usage, complete }
}

/** Passes a generator's values through and hands its return value to `done`. */
async function* capture<T, R>(gen: AsyncGenerator<T, R, void>, done: (value: R) => void): AsyncGenerator<T, void, void> {
  done(yield* gen)
}
