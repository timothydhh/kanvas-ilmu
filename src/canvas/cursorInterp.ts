/**
 * Cursor interpolation for live teammate cursors (U20-A).
 *
 * Cursor updates arrive throttled (≤ 20/s over the channel), so drawing the raw
 * positions looks steppy. We ease each cursor toward its latest target every
 * animation frame and write the result straight to the DOM (transform only, no
 * React re-render per frame — same rule as the camera loop in useCanvasCamera).
 *
 * This module is the pure math so it can be unit-tested without a DOM.
 */

export interface Vec {
  x: number
  y: number
}

/**
 * Exponential smoothing toward `target`, frame-rate independent.
 * `halfLife` is the time in ms for the gap to halve; smaller = snappier.
 * Returns the new position; when it is within `epsilon` of the target it snaps.
 */
export function easeToward(current: Vec, target: Vec, dtMs: number, halfLife = 60, epsilon = 0.1): Vec {
  if (halfLife <= 0) return target
  const t = 1 - Math.pow(0.5, dtMs / halfLife)
  const nx = current.x + (target.x - current.x) * t
  const ny = current.y + (target.y - current.y) * t
  const close = Math.abs(target.x - nx) < epsilon && Math.abs(target.y - ny) < epsilon
  return close ? { x: target.x, y: target.y } : { x: nx, y: ny }
}

/** True once a cursor has eased to within epsilon of its target (lets a loop idle). */
export function atTarget(current: Vec, target: Vec, epsilon = 0.1): boolean {
  return Math.abs(target.x - current.x) < epsilon && Math.abs(target.y - current.y) < epsilon
}

/** The CSS transform that places a cursor at a world point (written directly to the node). */
export function cursorTransform(p: Vec): string {
  return `translate(${p.x}px, ${p.y}px)`
}
