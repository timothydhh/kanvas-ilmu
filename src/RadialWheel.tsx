import { useEffect, useRef, useState } from 'react'
import type { ClusterTheme, WheelDirection, WheelSlot } from './types'

export const WHEEL_SLOTS: WheelSlot[] = [
  { id: 'ppt', direction: 'up', label: 'PPT Slides', icon: '📊' },
  { id: 'photo', direction: 'right', label: 'Diagram & Foto', icon: '🖼️' },
  { id: 'notes', direction: 'down', label: 'Catatan PDF', icon: '📝' },
  { id: 'shortcut', direction: 'left', label: 'Brief & Shortcut', icon: '⚡' },
]

const DIR_OFFSET: Record<WheelDirection, { dx: number; dy: number }> = {
  up: { dx: 0, dy: -1 },
  right: { dx: 1, dy: 0 },
  down: { dx: 0, dy: 1 },
  left: { dx: -1, dy: 0 },
}

const RADIUS = 92
const EDGE_PAD = 175

export interface WheelTarget {
  /** 'node' = unique content for one node; 'container' = aggregate of all nodes in a cluster. */
  scope: 'node' | 'container'
  id: string
  label: string
  theme: ClusterTheme
}

interface Props {
  openAt: { x: number; y: number }
  target: WheelTarget
  onSelect: (direction: WheelDirection) => void
  onClose: () => void
}

/**
 * Hold-Shift radial wheel. Opens centered on the cursor (clamped to viewport),
 * and warps the OS pointer-feel by placing the hub under the cursor so the
 * cursor sits in the middle of the wheel when opened.
 */
export default function RadialWheel({ openAt, target, onSelect, onClose }: Props) {
  const [selected, setSelected] = useState<WheelDirection | null>(null)
  const hubRef = useRef({ x: openAt.x, y: openAt.y })

  // Clamp the hub so the whole wheel stays on screen; cursor is the center.
  const cx = Math.min(window.innerWidth - EDGE_PAD, Math.max(EDGE_PAD, openAt.x))
  const cy = Math.min(window.innerHeight - EDGE_PAD, Math.max(EDGE_PAD, openAt.y))
  hubRef.current = { x: cx, y: cy }

  useEffect(() => {
    const pickByVector = (px: number, py: number) => {
      const dx = px - hubRef.current.x
      const dy = py - hubRef.current.y
      if (Math.hypot(dx, dy) < 28) {
        setSelected(null)
        return
      }
      const angle = Math.atan2(dy, dx) // -pi..pi
      // right=0, down=pi/2, left=pi, up=-pi/2
      let dir: WheelDirection
      if (angle >= -Math.PI / 4 && angle < Math.PI / 4) dir = 'right'
      else if (angle >= Math.PI / 4 && angle < (3 * Math.PI) / 4) dir = 'down'
      else if (angle >= -(3 * Math.PI) / 4 && angle < -Math.PI / 4) dir = 'up'
      else dir = 'left'
      setSelected(dir)
    }

    const onMove = (e: MouseEvent) => pickByVector(e.clientX, e.clientY)

    const onKey = (e: KeyboardEvent) => {
      const map: Record<string, WheelDirection> = {
        ArrowUp: 'up', w: 'up', W: 'up',
        ArrowRight: 'right', d: 'right', D: 'right',
        ArrowDown: 'down', s: 'down', S: 'down',
        ArrowLeft: 'left', a: 'left', A: 'left',
      }
      if (map[e.key]) {
        e.preventDefault()
        setSelected(map[e.key])
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        if (selected) onSelect(selected)
        onClose()
      }
      if (e.key === 'Escape') onClose()
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [selected, onSelect, onClose])

  return (
    <div className="wheel-overlay" onContextMenu={(e) => e.preventDefault()}>
      <div
        className={`wheel theme-${target.theme} scope-${target.scope}`}
        style={{ left: cx, top: cy }}
      >
        <div className="wheel-hub">
          <span className="wheel-hub-scope">{target.scope === 'container' ? 'KOTAK' : 'NODE'}</span>
          <span className="wheel-hub-label">{target.label}</span>
        </div>
        {WHEEL_SLOTS.map((slot) => {
          const off = DIR_OFFSET[slot.direction]
          const isSel = selected === slot.direction
          return (
            <button
              key={slot.id}
              type="button"
              className={`wheel-bubble ${isSel ? 'is-selected' : ''}`}
              style={{
                left: off.dx * RADIUS,
                top: off.dy * RADIUS,
              }}
              onMouseDown={(e) => {
                e.preventDefault()
                onSelect(slot.direction)
                onClose()
              }}
            >
              <span className="wheel-icon">{slot.icon}</span>
              <span className="wheel-label">{slot.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
