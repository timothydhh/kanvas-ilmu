import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { THEME_COLOR } from './theme'
import type { ClusterTheme, WheelDirection, WheelSlot } from './types'

export const WHEEL_SLOTS: WheelSlot[] = [
  { id: 'ppt', direction: 'up', label: 'Slides', icon: '📊' },
  { id: 'photo', direction: 'right', label: 'Diagrams', icon: '🖼️' },
  { id: 'notes', direction: 'down', label: 'Notes', icon: '📝' },
  { id: 'shortcut', direction: 'left', label: 'Brief & AI', icon: '⚡' },
]

const DIR_OFFSET: Record<WheelDirection, { dx: number; dy: number }> = {
  up: { dx: 0, dy: -1 },
  right: { dx: 1, dy: 0 },
  down: { dx: 0, dy: 1 },
  left: { dx: -1, dy: 0 },
}

const KEY_DIR: Record<string, WheelDirection> = {
  ArrowUp: 'up', w: 'up', W: 'up',
  ArrowRight: 'right', d: 'right', D: 'right',
  ArrowDown: 'down', s: 'down', S: 'down',
  ArrowLeft: 'left', a: 'left', A: 'left',
}

const RADIUS = 96
const EDGE_PAD = 175
const DEAD_ZONE = 30

export interface WheelTarget {
  /** 'node' = that node's own material; 'container' = all nodes in the box combined. */
  scope: 'node' | 'container'
  id: string
  label: string
  sublabel: string
  theme: ClusterTheme
}

interface Props {
  openAt: { x: number; y: number }
  target: WheelTarget
  /** 'hold' = opened by holding Shift, confirmed on release. 'click' = opened from the HUD button. */
  mode: 'hold' | 'click'
  onSelect: (direction: WheelDirection) => void
  onClose: () => void
}

export default function RadialWheel({ openAt, target, mode, onSelect, onClose }: Props) {
  const [selected, setSelected] = useState<WheelDirection | null>(null)
  const selectedRef = useRef<WheelDirection | null>(null)
  const cbRef = useRef({ onSelect, onClose })
  cbRef.current = { onSelect, onClose }

  // The hub sits under the cursor, clamped so the wheel stays on screen.
  const cx = Math.min(window.innerWidth - EDGE_PAD, Math.max(EDGE_PAD, openAt.x))
  const cy = Math.min(window.innerHeight - EDGE_PAD, Math.max(EDGE_PAD, openAt.y))

  useEffect(() => {
    const pick = (dir: WheelDirection | null) => {
      selectedRef.current = dir
      setSelected(dir)
    }
    const confirm = () => {
      if (selectedRef.current) cbRef.current.onSelect(selectedRef.current)
      cbRef.current.onClose()
    }
    const onMove = (e: MouseEvent) => {
      const dx = e.clientX - cx
      const dy = e.clientY - cy
      if (Math.hypot(dx, dy) < DEAD_ZONE) return pick(null)
      const angle = Math.atan2(dy, dx)
      const q = Math.PI / 4
      if (angle >= -q && angle < q) pick('right')
      else if (angle >= q && angle < 3 * q) pick('down')
      else if (angle >= -3 * q && angle < -q) pick('up')
      else pick('left')
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (KEY_DIR[e.key]) {
        e.preventDefault()
        pick(KEY_DIR[e.key])
      } else if (e.key === 'Enter') {
        e.preventDefault()
        confirm()
      } else if (e.key === 'Escape') {
        cbRef.current.onClose()
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (mode === 'hold' && e.key === 'Shift') confirm()
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [cx, cy, mode])

  const style = {
    left: cx,
    top: cy,
    '--wheel': THEME_COLOR[target.theme],
  } as CSSProperties

  return (
    <div
      className="wheel-overlay"
      style={{ '--cx': `${cx}px`, '--cy': `${cy}px` } as CSSProperties}
      onMouseDown={() => cbRef.current.onClose()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className={`wheel scope-${target.scope}`} style={style} onMouseDown={(e) => e.stopPropagation()}>
        <div className="wheel-ring" />
        {selected && <div className={`wheel-sector dir-${selected}`} />}
        <div className="wheel-hub">
          <span className="wheel-hub-scope">{target.scope === 'container' ? 'Box · combined' : 'Node'}</span>
          <span className="wheel-hub-label">{target.label}</span>
          <span className="wheel-hub-sub">{target.sublabel}</span>
        </div>
        {WHEEL_SLOTS.map((slot) => {
          const off = DIR_OFFSET[slot.direction]
          return (
            <button
              key={slot.id}
              type="button"
              className={`wheel-bubble ${selected === slot.direction ? 'is-selected' : ''}`}
              style={{ left: off.dx * RADIUS, top: off.dy * RADIUS }}
              onMouseEnter={() => {
                selectedRef.current = slot.direction
                setSelected(slot.direction)
              }}
              onMouseDown={(e) => {
                e.preventDefault()
                e.stopPropagation()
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
      <div className="wheel-help" style={{ left: cx, top: cy + RADIUS + 78 }}>
        {mode === 'hold' ? 'Point or use WASD · release Shift to open' : 'Click an option · Esc to close'}
      </div>
    </div>
  )
}
