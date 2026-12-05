/**
 * Timeline / Gantt view (A3.5). Tasks and milestones with dates become bars on
 * a day grid. Student mode shows due dates as single-day markers; project mode
 * shows start→due spans. Dragging a bar shifts its dates; the drag writes the
 * live x to the DOM and commits one op on release (no per-frame re-render).
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { ViewNode } from '../types'
import { barGeometry, dragDays, shiftDatesPatch, timelineBars, timelineRange, toYmd, DAY_MS } from './timeline'

export type TimelineMode = 'student' | 'project'

export interface BoardTimelineProps {
  nodes: readonly ViewNode[]
  mode: TimelineMode
  onModeChange: (mode: TimelineMode) => void
  /** Commit a date shift for a node (days > 0 = later). */
  onShiftDates: (nodeId: string, patch: { startDate?: string; dueDate?: string }) => void
  /** Open a node's brief. */
  onOpen: (nodeId: string) => void
  canEdit?: boolean
}

const PX_PER_DAY = 36
const ROW_H = 38

export function BoardTimeline({ nodes, mode, onModeChange, onShiftDates, onOpen, canEdit }: BoardTimelineProps) {
  const bars = timelineBars(nodes)
  const range = timelineRange(bars)
  const gridRef = useRef<HTMLDivElement>(null)
  const [dragId, setDragId] = useState<string | null>(null)

  const startDrag = (e: ReactPointerEvent<HTMLDivElement>, nodeId: string) => {
    if (!canEdit) return
    e.preventDefault()
    e.stopPropagation()
    const bar = e.currentTarget
    const startX = e.clientX
    const baseLeft = parseFloat(bar.style.left || '0')
    setDragId(nodeId)
    const move = (ev: PointerEvent) => {
      bar.style.left = `${baseLeft + (ev.clientX - startX)}px`
    }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setDragId(null)
      const node = nodes.find((n) => n.id === nodeId)
      const days = dragDays(ev.clientX - startX, PX_PER_DAY)
      if (node && days !== 0) onShiftDates(nodeId, shiftDatesPatch(node, days))
      else bar.style.left = `${baseLeft}px` // snap back on a no-op drag
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  // Day tick labels along the top.
  const ticks = Array.from({ length: range.days + 1 }, (_, i) => range.min + i * DAY_MS)

  return (
    <div className="timeline-view">
      <div className="timeline-bar-head">
        <div className="segmented panel" role="group" aria-label="Timeline mode">
          <button className={mode === 'student' ? 'is-active' : ''} onClick={() => onModeChange('student')}>Student</button>
          <button className={mode === 'project' ? 'is-active' : ''} onClick={() => onModeChange('project')}>Project</button>
        </div>
        <span className="timeline-hint">{canEdit ? 'Drag a bar to move its dates' : 'Read-only'}</span>
      </div>

      {bars.length === 0 ? (
        <p className="timeline-empty">No dated tasks yet. Give a task a start or due date to see it here.</p>
      ) : (
        <div className="timeline-scroll">
          <div className="timeline-grid" ref={gridRef} style={{ width: (range.days + 1) * PX_PER_DAY, height: bars.length * ROW_H + 28 }}>
            <div className="timeline-ticks">
              {ticks.map((ms, i) => (
                <div key={ms} className="timeline-tick" style={{ left: i * PX_PER_DAY, width: PX_PER_DAY }}>
                  {new Date(ms).getUTCDate()}
                </div>
              ))}
            </div>
            {bars.map((bar, row) => {
              const g = barGeometry(bar, range, PX_PER_DAY)
              // Student mode collapses a span to its due-date marker.
              const width = mode === 'student' ? PX_PER_DAY : g.width
              const x = mode === 'student' ? barGeometry({ ...bar, start: bar.end }, range, PX_PER_DAY).x : g.x
              return (
                <div
                  key={bar.node.id}
                  className={`timeline-bar kind-${bar.node.kind}${dragId === bar.node.id ? ' is-dragging' : ''}`}
                  style={{ left: x, width, top: 28 + row * ROW_H }}
                  title={`${bar.node.title} · ${toYmd(bar.start)}${bar.end !== bar.start ? ` → ${toYmd(bar.end)}` : ''}`}
                  onPointerDown={(e) => startDrag(e, bar.node.id)}
                  onDoubleClick={() => onOpen(bar.node.id)}
                >
                  <span className="timeline-bar-label">{bar.node.title}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
