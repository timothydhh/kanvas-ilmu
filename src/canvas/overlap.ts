/**
 * Keep node cards from sitting on top of each other. Pure geometry so it can be
 * unit tested without a DOM: given the node rectangles, it nudges any that
 * overlap apart until none do (or a step cap is hit), preferring the smallest
 * movement. Used on drop (so a drag never leaves two cards stacked) and from a
 * "Tidy overlaps" action.
 */
import { NODE_H, NODE_W } from '../theme'

export interface Box {
  id: string
  x: number
  y: number
  w: number
  h: number
}

/** Gap kept between two cards after they are pushed apart. */
export const OVERLAP_GAP = 16

const sizeOf = (b: Partial<Box>) => ({ w: b.w ?? NODE_W, h: b.h ?? NODE_H })

/** Do two rectangles overlap (with an optional gap counted as overlap)? */
export function overlaps(a: Box, b: Box, gap = 0): boolean {
  return (
    a.x < b.x + b.w + gap &&
    a.x + a.w + gap > b.x &&
    a.y < b.y + b.h + gap &&
    a.y + a.h + gap > b.y
  )
}

/**
 * Resolve overlaps among `nodes`. Returns new positions keyed by id for the
 * nodes that moved (unchanged nodes are omitted). `fixed` ids never move (e.g.
 * the card the user is holding); everything else gives way. Deterministic:
 * iterates in id order and separates each overlapping pair along the axis of
 * least penetration, which keeps the layout close to the original.
 */
export function resolveOverlaps(
  nodes: readonly Partial<Box>[],
  opts: { fixed?: ReadonlySet<string>; gap?: number; maxPasses?: number } = {},
): Map<string, { x: number; y: number }> {
  const gap = opts.gap ?? OVERLAP_GAP
  const fixed = opts.fixed ?? new Set<string>()
  const maxPasses = opts.maxPasses ?? 12

  // Work on a mutable copy with resolved sizes.
  const boxes: Box[] = nodes
    .filter((n): n is Partial<Box> & { id: string } => typeof n.id === 'string')
    .map((n) => ({ id: n.id, x: n.x ?? 0, y: n.y ?? 0, ...sizeOf(n) }))
  const start = new Map(boxes.map((b) => [b.id, { x: b.x, y: b.y }]))

  for (let pass = 0; pass < maxPasses; pass++) {
    let moved = false
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]
        const b = boxes[j]
        if (!overlaps(a, b, gap)) continue
        // Penetration depth on each axis (including the gap).
        const dx = Math.min(a.x + a.w + gap - b.x, b.x + b.w + gap - a.x)
        const dy = Math.min(a.y + a.h + gap - b.y, b.y + b.h + gap - a.y)
        const aFixed = fixed.has(a.id)
        const bFixed = fixed.has(b.id)
        if (aFixed && bFixed) continue
        // Push along the axis of least penetration.
        if (dx < dy) {
          const dir = a.x <= b.x ? 1 : -1
          shift(a, b, aFixed, bFixed, dx * dir, 0)
        } else {
          const dir = a.y <= b.y ? 1 : -1
          shift(a, b, aFixed, bFixed, 0, dy * dir)
        }
        moved = true
      }
    }
    if (!moved) break
  }

  const out = new Map<string, { x: number; y: number }>()
  for (const b of boxes) {
    const s = start.get(b.id)!
    if (Math.round(b.x) !== Math.round(s.x) || Math.round(b.y) !== Math.round(s.y)) {
      out.set(b.id, { x: Math.round(b.x), y: Math.round(b.y) })
    }
  }
  return out
}

/** Move b away from a (or split the move) along (mx,my). a is the lower-index / anchor box. */
function shift(a: Box, b: Box, aFixed: boolean, bFixed: boolean, mx: number, my: number): void {
  if (bFixed) {
    // b can't move: push a the other way by the full amount.
    a.x -= mx
    a.y -= my
  } else if (aFixed) {
    b.x += mx
    b.y += my
  } else {
    // Split the separation so both give way equally.
    a.x -= mx / 2
    a.y -= my / 2
    b.x += mx / 2
    b.y += my / 2
  }
}

/** True if any two nodes overlap (with the gap). For enabling a "Tidy" action. */
export function hasOverlaps(nodes: readonly Partial<Box>[], gap = OVERLAP_GAP): boolean {
  const boxes: Box[] = nodes
    .filter((n): n is Partial<Box> & { id: string } => typeof n.id === 'string')
    .map((n) => ({ id: n.id, x: n.x ?? 0, y: n.y ?? 0, ...sizeOf(n) }))
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) if (overlaps(boxes[i], boxes[j], gap)) return true
  return false
}
