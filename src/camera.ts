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

const FRAME_MS = 1000 / 60

export function createCamera(x = 0, y = 0, scale = 1): CameraState {
  return { x, y, scale, targetX: x, targetY: y, targetScale: scale, vx: 0, vy: 0 }
}

export function clampScale(s: number): number {
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, s))
}

/** Screen -> world projection. */
export function screenToWorld(cam: CameraState, clientX: number, clientY: number) {
  return { x: (clientX - cam.x) / cam.scale, y: (clientY - cam.y) / cam.scale }
}

export function cameraTransform(cam: CameraState): string {
  return `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.scale})`
}

export interface WheelMomentum {
  streak: number
  lastSign: number
  lastTime: number
}

export function createWheelMomentum(): WheelMomentum {
  return { streak: 1, lastSign: 0, lastTime: 0 }
}

/** Zoom the target by `factor`, keeping the screen point (cx, cy) fixed in world space. */
export function zoomAt(cam: CameraState, factor: number, cx: number, cy: number) {
  const s = cam.targetScale
  const next = clampScale(s * factor)
  cam.targetX = cx - ((cx - cam.targetX) / s) * next
  cam.targetY = cy - ((cy - cam.targetY) / s) * next
  cam.targetScale = next
}

/** Apple-style procedural wheel zoom (spec 3.2), anchored to the cursor. */
export function applyWheelZoom(
  cam: CameraState,
  deltaY: number,
  cursorX: number,
  cursorY: number,
  mom: WheelMomentum,
  now: number,
) {
  const sign = Math.sign(deltaY)
  if (sign === 0) return
  const dt = now - mom.lastTime
  mom.streak = dt < 140 && sign === mom.lastSign ? Math.min(3.2, mom.streak + 0.22) : 1
  mom.lastSign = sign
  mom.lastTime = now

  const m = Math.min(120, Math.abs(deltaY))
  const accelCurve = Math.pow(m / 38, 1.25) * mom.streak
  const ds = -sign * Math.min(0.32, Math.max(0.035, 0.055 * accelCurve))
  zoomAt(cam, 1 + ds, cursorX, cursorY)
}

/** Convert a per-60fps-frame smoothing factor to the actual frame duration. */
function frameAlpha(alpha: number, dt: number) {
  return 1 - Math.pow(1 - alpha, dt / FRAME_MS)
}

/**
 * Spring + kinetic coasting step. Call once per rAF with the elapsed ms.
 *
 * - Frame-rate independent, so 120Hz displays feel the same as 60Hz.
 * - Position and scale share one smoothing factor while zooming. With
 *   different factors the point under the cursor drifts during the zoom
 *   animation; with a shared factor it stays put.
 */
export function stepCamera(cam: CameraState, opts: { dragging: boolean }, dt = FRAME_MS) {
  const f = dt / FRAME_MS

  if (!opts.dragging && (cam.vx !== 0 || cam.vy !== 0)) {
    cam.targetX += cam.vx * f
    cam.targetY += cam.vy * f
    const damp = Math.pow(0.91, f)
    cam.vx *= damp
    cam.vy *= damp
    if (Math.abs(cam.vx) < 0.01) cam.vx = 0
    if (Math.abs(cam.vy) < 0.01) cam.vy = 0
  }

  const zooming = Math.abs(cam.targetScale - cam.scale) > 0.0005
  const a = frameAlpha(opts.dragging && !zooming ? 0.55 : 0.22, dt)

  cam.x += (cam.targetX - cam.x) * a
  cam.y += (cam.targetY - cam.y) * a
  cam.scale += (cam.targetScale - cam.scale) * a

  // Snap once close enough so the view settles instead of shimmering.
  if (Math.abs(cam.targetX - cam.x) < 0.05) cam.x = cam.targetX
  if (Math.abs(cam.targetY - cam.y) < 0.05) cam.y = cam.targetY
  if (Math.abs(cam.targetScale - cam.scale) < 0.0005) cam.scale = cam.targetScale
}

/**
 * Release fling (spec 3.3). `vx`/`vy` are pointer velocity in px/ms.
 * A pause longer than 65ms before release cancels the fling.
 */
export function applyFling(cam: CameraState, vx: number, vy: number, pauseBeforeRelease: number) {
  if (pauseBeforeRelease > 65) {
    cam.vx = 0
    cam.vy = 0
    return
  }
  const vp = Math.hypot(vx, vy)
  const boost = 1 + Math.min(1.45, Math.pow(vp, 1.35) * 0.55)
  cam.vx = vx * 16 * boost
  cam.vy = vy * 16 * boost
}
