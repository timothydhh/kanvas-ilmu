import { useEffect, useRef } from 'react'
import type { CameraState } from '../camera'
import { NODE_H, NODE_W, STATUS_COLOR, THEME_COLOR } from '../theme'
import type { ViewGraph } from '../types'
import './minimap.css'

const W = 200
const H = 130
const PAD = 120

/**
 * A small overview of the whole board with the part you're looking at outlined (T12). Click or drag to move the
 * camera there. The outline follows the camera through requestAnimationFrame and a ref, so panning never re-renders.
 */
export function Minimap({ graph, camRef, onJump }: { graph: ViewGraph; camRef: { current: CameraState }; onJump: (wx: number, wy: number) => void }) {
  const view = useRef<SVGRectElement>(null)
  const xs = [...graph.clusters.flatMap((c) => [c.x, c.x + c.w]), ...graph.nodes.flatMap((n) => [n.x, n.x + NODE_W])]
  const ys = [...graph.clusters.flatMap((c) => [c.y, c.y + c.h]), ...graph.nodes.flatMap((n) => [n.y, n.y + NODE_H])]
  const minX = (xs.length ? Math.min(...xs) : 0) - PAD
  const minY = (ys.length ? Math.min(...ys) : 0) - PAD
  const w = (xs.length ? Math.max(...xs) : 800) + PAD - minX
  const h = (ys.length ? Math.max(...ys) : 600) + PAD - minY
  const k = Math.min(W / w, H / h)
  const offX = (W - w * k) / 2
  const offY = (H - h * k) / 2
  const mapX = (x: number) => offX + (x - minX) * k
  const mapY = (y: number) => offY + (y - minY) * k

  const geo = useRef({ minX, minY, k, offX, offY })
  geo.current = { minX, minY, k, offX, offY }

  useEffect(() => {
    let raf = 0
    const tick = () => {
      const el = view.current
      const cam = camRef.current
      if (el) {
        const g = geo.current
        el.setAttribute('x', String(g.offX + (-cam.x / cam.scale - g.minX) * g.k))
        el.setAttribute('y', String(g.offY + (-cam.y / cam.scale - g.minY) * g.k))
        el.setAttribute('width', String((window.innerWidth / cam.scale) * g.k))
        el.setAttribute('height', String((window.innerHeight / cam.scale) * g.k))
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [camRef])

  const jump = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const g = geo.current
    onJump(g.minX + (e.clientX - r.left - g.offX) / g.k, g.minY + (e.clientY - r.top - g.offY) / g.k)
  }

  return (
    <svg
      className="minimap panel"
      width={W}
      height={H}
      role="img"
      aria-label="Board overview. Click or drag to move the view."
      onPointerDown={(e) => {
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        jump(e)
      }}
      onPointerMove={(e) => {
        if (e.buttons === 1) jump(e)
      }}
    >
      {graph.clusters.map((c) => (
        <rect key={c.id} x={mapX(c.x)} y={mapY(c.y)} width={Math.max(2, c.w * k)} height={Math.max(2, c.h * k)} rx={3} className="mm-box" style={{ fill: THEME_COLOR[c.theme] }} />
      ))}
      {graph.nodes.map((n) => (
        <rect key={n.id} x={mapX(n.x)} y={mapY(n.y)} width={Math.max(2, NODE_W * k)} height={Math.max(2, NODE_H * k)} rx={1.5} style={{ fill: STATUS_COLOR[n.status] }} className="mm-node" />
      ))}
      <rect ref={view} className="mm-view" />
    </svg>
  )
}
