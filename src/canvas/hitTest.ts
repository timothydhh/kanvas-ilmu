/**
 * Geometric hit-testing for the canvas, used to open the radial wheel on the
 * right target even when a box is drawn over the nodes.
 *
 * The bug this fixes: after "select all" + "group into a box", a new box covers
 * every node, and `document.elementFromPoint` can land on the box frame instead
 * of the node — so the node's wheel (its sub-canvas) couldn't be opened. Picking
 * the node by its rectangle, independent of DOM stacking, makes it reliable.
 *
 * Pure (no DOM), so it is unit-tested.
 */
import { NODE_H, NODE_W } from '../theme'

export interface NodeRect {
  id: string
  x: number
  y: number
  w?: number
  h?: number
}

const contains = (n: NodeRect, x: number, y: number) =>
  x >= n.x && x <= n.x + (n.w ?? NODE_W) && y >= n.y && y <= n.y + (n.h ?? NODE_H)

/**
 * The topmost node whose card contains the world point, or null. "Topmost" =
 * last in the array, matching the canvas render order (later siblings paint on
 * top). Returns the node id so the caller can build the wheel target.
 */
export function nodeAtPoint(nodes: readonly NodeRect[], x: number, y: number): string | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (contains(nodes[i], x, y)) return nodes[i].id
  }
  return null
}
