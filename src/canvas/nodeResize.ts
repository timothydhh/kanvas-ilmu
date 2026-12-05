/**
 * Node resize math (U1). Dragging a node's corner sets an explicit w/h via
 * `update_node { w, h }` (K1). Pure and clamped to the K1 bounds so the batch
 * always validates; unit-tested without a DOM.
 */
import { LIMITS } from '../shared/ops'

export const NODE_MIN = LIMITS.minNodeSize // 40
export const NODE_MAX = LIMITS.maxNodeSize // 4000

export const clampNodeSize = (v: number): number => Math.round(Math.min(NODE_MAX, Math.max(NODE_MIN, v)))

/**
 * New size after dragging the bottom-right corner by (dx, dy) in world units,
 * starting from (startW, startH). Both axes clamped to the K1 range.
 */
export function resizeFromCorner(startW: number, startH: number, dx: number, dy: number): { w: number; h: number } {
  return { w: clampNodeSize(startW + dx), h: clampNodeSize(startH + dy) }
}
