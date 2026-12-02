export interface CameraState {
  x: number
  y: number
  scale: number
  targetX: number
  targetY: number
  targetScale: number
  vx: number
  vy: number
}

export const SCALE_MIN = 0.32
export const SCALE_MAX = 2.1
export const SEMANTIC_ZOOM_THRESHOLD = 0.68

export function createCamera(x = 0, y = 0, scale = 1): CameraState {
  return {
    x,
    y,
    scale,
    targetX: x,
    targetY: y,
    targetScale: scale,
    vx: 0,
    vy: 0,
  }
}

export function clampScale(s: number): number {
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, s))
}

/** Screen -> world projection. */
export function screenToWorld(cam: CameraState, clientX: number, clientY: number) {
  return {
    x: (clientX - cam.x) / cam.scale,
    y: (clientY - cam.y) / cam.scale,
  }
}

export function cameraTransform(cam: CameraState): string {
  return `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.scale})`
}

/**
 * Apple-style procedural wheel/trackpad zoom anchored to the cursor.
 * Mutates cam targets. `streakRef`/`lastRef` track scroll momentum between calls.
 */
export interface WheelMomentum {
  streak: number
  lastSign: number
  lastTime: number
}

export function createWheelMomentum(): WheelMomentum {
  return { streak: 1, lastSign: 0, lastTime: 0 }
}

export function applyWheelZoom(
  cam: CameraState,
  deltaY: number,
  cursorX: number,
  cursorY: number,
  mom: WheelMomentum,
  now: number,
) {
  const sign = Math.sign(deltaY)
  const dt = now - mom.lastTime

  if (dt < 140 && sign === mom.lastSign && sign !== 0) {
    mom.streak = Math.min(3.2, mom.streak + 0.22)
  } else {
    mom.streak = 1
  }
  mom.lastSign = sign
  mom.lastTime = now

  const m = Math.min(120, Math.abs(deltaY))
  const accelCurve = Math.pow(m / 38, 1.25) * mom.streak
  const ds = -sign * Math.min(0.32, Math.max(0.035, 0.055 * accelCurve))

  const sTarget = cam.targetScale
  const sNext = clampScale(sTarget * (1 + ds))

  // Anchor zoom so the point under the cursor stays fixed in world space.
  cam.targetX = cursorX - ((cursorX - cam.targetX) / sTarget) * sNext
  cam.targetY = cursorY - ((cursorY - cam.targetY) / sTarget) * sNext
  cam.targetScale = sNext
}

/**
 * Spring-damper + kinetic coasting frame step. Call once per rAF.
 * Smoothing is tuned for comfort/accuracy: critically-damped-ish feel with
 * a gentle coast and a dead-zone snap so the camera settles cleanly.
 */
export interface StepOptions {
  dragging: boolean
  zooming: boolean
  bounds?: { w: number; h: number; viewW: number; viewH: number }
}

export function stepCamera(cam: CameraState, opts: StepOptions) {
  // Kinetic coasting: integrate fling velocity into the target while not dragging.
  if (!opts.dragging && (Math.abs(cam.vx) > 0.01 || Math.abs(cam.vy) > 0.01)) {
    cam.targetX += cam.vx
    cam.targetY += cam.vy
    // Viscous exponential damping.
    cam.vx *= 0.91
    cam.vy *= 0.91
    if (Math.abs(cam.vx) < 0.01) cam.vx = 0
    if (Math.abs(cam.vy) < 0.01) cam.vy = 0
  }

  // Positional smoothing factor. Higher while dragging for 1:1 feel,
  // lower while coasting/zooming for a smooth, accurate glide.
  const alpha = opts.dragging ? 0.55 : opts.zooming ? 0.22 : 0.3

  cam.x += (cam.targetX - cam.x) * alpha
  cam.y += (cam.targetY - cam.y) * alpha
  cam.scale += (cam.targetScale - cam.scale) * 0.24

  // Dead-zone snap to avoid sub-pixel jitter that reads as "shaky".
  if (Math.abs(cam.targetX - cam.x) < 0.05) cam.x = cam.targetX
  if (Math.abs(cam.targetY - cam.y) < 0.05) cam.y = cam.targetY
  if (Math.abs(cam.targetScale - cam.scale) < 0.0005) cam.scale = cam.targetScale
}

/**
 * Drag-release fling. `pauseBeforeRelease` > 65ms zeroes velocity to prevent
 * accidental drift (per spec).
 */
export function applyFling(
  cam: CameraState,
  dx: number,
  dy: number,
  dt: number,
  pauseBeforeRelease: number,
) {
  if (pauseBeforeRelease > 65 || dt <= 0) {
    cam.vx = 0
    cam.vy = 0
    return
  }
  const vp = Math.sqrt(dx * dx + dy * dy) / dt // px/ms
  const boost = 1 + Math.min(1.45, Math.pow(vp, 1.35) * 0.55)
  cam.vx = (dx / dt) * 16 * boost
  cam.vy = (dy / dt) * 16 * boost
}
