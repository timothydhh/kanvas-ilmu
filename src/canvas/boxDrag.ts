/**
 * Pure math for dragging a box (cluster) and the nodes inside it, so the whole
 * frame moves together — like dragging a frame in Figma. The component keeps the
 * live pointer handling; this module just computes where things land, so it can
 * be unit tested without the DOM.
 */

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * The box's new top-left after a drag delta, clamped so the whole box stays
 * inside the world, plus the actual shift applied (which the children move by).
 * The shift can be smaller than the requested delta when the box hits an edge.
 */
export function clampBoxMove(
  box: Pick<Rect, 'x' | 'y' | 'w' | 'h'>,
  dx: number,
  dy: number,
  world: { w: number; h: number },
): { x: number; y: number; shiftX: number; shiftY: number } {
  const x = clamp(box.x + dx, 0, Math.max(0, world.w - box.w))
  const y = clamp(box.y + dy, 0, Math.max(0, world.h - box.h))
  return { x, y, shiftX: x - box.x, shiftY: y - box.y }
}

/** Apply a shift to each child node's position. Pure: returns new positions, keyed by id. */
export function shiftChildren(
  children: readonly { id: string; x: number; y: number }[],
  shiftX: number,
  shiftY: number,
): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  for (const c of children) out.set(c.id, { x: c.x + shiftX, y: c.y + shiftY })
  return out
}

/** `box:<id>` is how a box drag is tagged through the shared camera item-drag path. */
export const boxDragId = (clusterId: string): string => `box:${clusterId}`
export const isBoxDragId = (id: string): boolean => id.startsWith('box:')
export const clusterIdOf = (boxDragId: string): string => boxDragId.slice('box:'.length)
