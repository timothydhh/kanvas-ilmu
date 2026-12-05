import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'
import {
  applyFling,
  applyWheelZoom,
  cameraTransform,
  clampScale,
  createCamera,
  createWheelMomentum,
  stepCamera,
  zoomAt,
  type CameraState,
} from './camera'

export interface Bounds {
  x: number
  y: number
  w: number
  h: number
}

interface Options {
  initial?: { x: number; y: number; scale: number }
  /** Called while an item (node/card) is dragged. Deltas are in world units. */
  onItemDrag?: (id: string, dx: number, dy: number) => void
  /** Called once when an item drag ends (pointer up or cancel). `moved` is false for a plain click. */
  onItemDragEnd?: (id: string, moved: boolean) => void
  /** Space was tapped (pressed and released without moving the mouse). Holding Space and moving pans instead. */
  onSpaceTap?: () => void
  /** Return false to ignore Space-pan and wheel zoom (e.g. a modal is open). */
  enabled?: () => boolean
}

const GRID_SIZE = 28

export function isTyping(): boolean {
  const el = document.activeElement as HTMLElement | null
  if (!el) return false
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable) return true
  // Focus inside a floating panel that carries its own buttons (chat window,
  // node brief, coverage, toolbar, …) must not reach canvas shortcuts —
  // otherwise Cmd+A, Space, Shift and Escape fire on the board behind it.
  // On a live board Cmd+A twice would delete every node for everyone (C1).
  // Every such panel carries the shared `panel` class; canvas nodes do not.
  return !!el.closest('.panel')
}

/**
 * Shared camera engine for the main map and the material sub-canvas:
 * rAF spring loop, drag pan with fling, cursor-anchored wheel/pinch zoom,
 * hold-Space panning, and item dragging.
 */
export function useCanvasCamera(opts: Options = {}) {
  const camRef = useRef<CameraState>(
    createCamera(opts.initial?.x ?? 0, opts.initial?.y ?? 0, opts.initial?.scale ?? 1),
  )
  const viewportEl = useRef<HTMLDivElement | null>(null)
  const wheelOff = useRef<(() => void) | null>(null)
  const worldRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const momRef = useRef(createWheelMomentum())
  const mouseRef = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
  const spaceRef = useRef(false)
  /** For telling a Space tap from a Space-hold pan. */
  const spaceInfo = useRef({ at: 0, moved: false })
  const optsRef = useRef(opts)
  optsRef.current = opts

  const [spacePan, setSpacePan] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [scale, setScale] = useState(camRef.current.scale)

  const drag = useRef({
    active: false,
    itemId: null as string | null,
    pointerId: -1,
    lastX: 0,
    lastY: 0,
    lastMoveT: 0,
    vx: 0,
    vy: 0,
    dist: 0,
    moved: false,
  })

  const isEnabled = () => optsRef.current.enabled?.() !== false

  // ---- render loop ----
  useEffect(() => {
    let raf = 0
    let last = performance.now()
    let shownScale = camRef.current.scale
    const loop = (now: number) => {
      const dt = Math.min(64, now - last)
      last = now
      const cam = camRef.current
      const panning = (drag.current.active && !drag.current.itemId) || spaceRef.current
      stepCamera(cam, { dragging: panning }, dt)

      if (worldRef.current) worldRef.current.style.transform = cameraTransform(cam)
      if (gridRef.current) {
        const g = GRID_SIZE * cam.scale
        gridRef.current.style.backgroundSize = `${g}px ${g}px`
        gridRef.current.style.backgroundPosition = `${cam.x}px ${cam.y}px`
      }
      const rounded = Math.round(cam.scale * 100) / 100
      if (rounded !== shownScale) {
        shownScale = rounded
        setScale(rounded)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [])

  // ---- hold Space + move the mouse to pan ----
  useEffect(() => {
    const stopSpace = () => {
      spaceRef.current = false
      setSpacePan(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || isTyping() || !isEnabled()) return
      e.preventDefault()
      if (!spaceRef.current) {
        spaceRef.current = true
        spaceInfo.current = { at: performance.now(), moved: false }
        camRef.current.vx = 0
        camRef.current.vy = 0
        setSpacePan(true)
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return
      const wasDown = spaceRef.current
      if (wasDown) e.preventDefault()
      stopSpace()
      const info = spaceInfo.current
      if (wasDown && !info.moved && performance.now() - info.at < 600 && isEnabled() && !isTyping()) optsRef.current.onSpaceTap?.()
    }
    const onMove = (e: MouseEvent) => {
      const dx = e.clientX - mouseRef.current.x
      const dy = e.clientY - mouseRef.current.y
      mouseRef.current = { x: e.clientX, y: e.clientY }
      if (spaceRef.current && !drag.current.active) {
        if (dx || dy) spaceInfo.current.moved = true
        camRef.current.targetX += dx
        camRef.current.targetY += dy
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('blur', stopSpace)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('blur', stopSpace)
    }
  }, [])

  // ---- wheel + trackpad pinch zoom (non-passive so the page never zooms) ----
  // A callback ref, not a plain ref object: some views unmount the canvas and mount a new viewport later
  // (the board's canvas/board/list switch). Attaching here means zoom follows the element that is on screen.
  const viewportRef = useCallback((el: HTMLDivElement | null) => {
    wheelOff.current?.()
    wheelOff.current = null
    viewportEl.current = el
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (!isEnabled()) return
      const cam = camRef.current
      if (e.ctrlKey) {
        // Trackpad pinch: small, frequent deltas. Use a continuous curve.
        zoomAt(cam, Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY)
        return
      }
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY
      applyWheelZoom(cam, dy, e.clientX, e.clientY, momRef.current, performance.now())
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    wheelOff.current = () => el.removeEventListener('wheel', onWheel)
  }, [])

  // ---- pointer drag (pan or item) ----
  const beginDrag = (e: React.PointerEvent, itemId: string | null) => {
    camRef.current.vx = 0
    camRef.current.vy = 0
    drag.current = {
      active: true,
      itemId,
      pointerId: e.pointerId,
      lastX: e.clientX,
      lastY: e.clientY,
      lastMoveT: performance.now(),
      vx: 0,
      vy: 0,
      dist: 0,
      moved: false,
    }
    setDragging(true)
  }

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    if (spaceRef.current || (e.button !== 0 && e.button !== 1)) return
    beginDrag(e, null)
    viewportEl.current?.setPointerCapture(e.pointerId)
  }, [])

  const startItemDrag = useCallback((id: string, e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.stopPropagation()
    if (spaceRef.current) return
    beginDrag(e, id)
    // Capture on the item itself so click/dblclick still fire on it.
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  }, [])

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const d = drag.current
    if (!d.active || e.pointerId !== d.pointerId) return
    const now = performance.now()
    const dx = e.clientX - d.lastX
    const dy = e.clientY - d.lastY
    const dt = Math.max(1, now - d.lastMoveT)
    d.lastX = e.clientX
    d.lastY = e.clientY
    d.lastMoveT = now
    d.dist += Math.hypot(dx, dy)
    if (d.dist > 3) d.moved = true

    const cam = camRef.current
    if (d.itemId) {
      optsRef.current.onItemDrag?.(d.itemId, dx / cam.scale, dy / cam.scale)
      return
    }
    cam.targetX += dx
    cam.targetY += dy
    // Smoothed pointer velocity so one jittery event can't spike the fling.
    d.vx = d.vx * 0.6 + (dx / dt) * 0.4
    d.vy = d.vy * 0.6 + (dy / dt) * 0.4
  }, [])

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    const d = drag.current
    if (!d.active || e.pointerId !== d.pointerId) return
    d.active = false
    setDragging(false)
    if (d.itemId) {
      optsRef.current.onItemDragEnd?.(d.itemId, d.moved)
    } else if (d.moved) {
      applyFling(camRef.current, d.vx, d.vy, performance.now() - d.lastMoveT)
    }
  }, [])

  // ---- programmatic camera moves ----
  const zoomBy = useCallback((factor: number) => {
    zoomAt(camRef.current, factor, window.innerWidth / 2, window.innerHeight / 2)
  }, [])

  const fitBounds = useCallback(
    (b: Bounds, o: { snap?: boolean; pad?: number; maxScale?: number } = {}) => {
      const pad = o.pad ?? 120
      const vw = window.innerWidth
      const vh = window.innerHeight
      const s = clampScale(Math.min(o.maxScale ?? 1.1, (vw - pad * 2) / b.w, (vh - pad * 2) / b.h))
      const cam = camRef.current
      cam.vx = 0
      cam.vy = 0
      cam.targetScale = s
      cam.targetX = vw / 2 - (b.x + b.w / 2) * s
      cam.targetY = vh / 2 - (b.y + b.h / 2) * s
      if (o.snap) {
        cam.x = cam.targetX
        cam.y = cam.targetY
        cam.scale = s
      }
    },
    [],
  )

  /** Center on a world point. `snap` jumps there at once (first load, reduced motion). */
  const focusOn = useCallback((wx: number, wy: number, s?: number, snap?: boolean) => {
    const cam = camRef.current
    const next = clampScale(s ?? Math.max(cam.targetScale, 0.9))
    cam.vx = 0
    cam.vy = 0
    cam.targetScale = next
    cam.targetX = window.innerWidth / 2 - wx * next
    cam.targetY = window.innerHeight / 2 - wy * next
    if (snap) {
      cam.x = cam.targetX
      cam.y = cam.targetY
      cam.scale = next
    }
  }, [])

  const wasDragged = useCallback(() => drag.current.moved, [])

  return {
    camRef,
    viewportRef,
    worldRef,
    gridRef,
    mouseRef,
    scale,
    spacePan,
    dragging,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
    startItemDrag,
    wasDragged,
    zoomBy,
    fitBounds,
    focusOn,
  }
}
