import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useCanvasCamera, type Bounds } from './useCanvasCamera'
import ZoomControls from './ZoomControls'
import { KIND_LABEL } from './theme'
import type { SubCanvasItem, SubCanvasState, SubSortMode, SubStage } from './types'

export const CARD_W = 260
export const CARD_H = 160
const LANES: SubStage[] = ['Input', 'Core Concept', 'Output']
const LANE_W = 400
const LANE_GAP = 40
const LANE_X0 = 200
const LANE_TOP = 140
const laneX = (i: number) => LANE_X0 + i * (LANE_W + LANE_GAP)

const SORT_LABEL: Record<SubSortMode, string> = {
  sequence: '🔢 Sequence',
  grid: '⊞ Grid',
  category: '🏷️ By stage',
}

/** Auto-layout (spec 4.4). */
export function layoutItems(items: SubCanvasItem[], mode: SubSortMode): SubCanvasItem[] {
  const sorted = [...items].sort((a, b) => a.order - b.order)
  if (mode === 'sequence') {
    return sorted.map((it, i) => ({ ...it, x: 380 + i * 320, y: 300 + (i % 2) * 120 }))
  }
  if (mode === 'grid') {
    return sorted.map((it, i) => ({ ...it, x: 380 + (i % 2) * 320, y: 240 + Math.floor(i / 2) * (CARD_H + 40) }))
  }
  const rows = [0, 0, 0]
  return sorted.map((it) => {
    const lane = LANES.indexOf(it.stage)
    const row = rows[lane]++
    return { ...it, x: laneX(lane) + (LANE_W - CARD_W) / 2, y: LANE_TOP + 90 + row * (CARD_H + 30) }
  })
}

function laneHeight(items: SubCanvasItem[]) {
  const maxRows = Math.max(1, ...LANES.map((l) => items.filter((it) => it.stage === l).length))
  return Math.max(520, 130 + maxRows * (CARD_H + 30))
}

function contentBounds(sub: SubCanvasState): Bounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const it of sub.items) {
    minX = Math.min(minX, it.x)
    minY = Math.min(minY, it.y)
    maxX = Math.max(maxX, it.x + CARD_W)
    maxY = Math.max(maxY, it.y + CARD_H)
  }
  if (sub.sortMode === 'category') {
    minX = Math.min(minX, laneX(0))
    minY = Math.min(minY, LANE_TOP)
    maxX = Math.max(maxX, laneX(2) + LANE_W)
    maxY = Math.max(maxY, LANE_TOP + laneHeight(sub.items))
  }
  if (!isFinite(minX)) return { x: 0, y: 0, w: 800, h: 600 }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

interface Props {
  sub: SubCanvasState
  setSub: Dispatch<SetStateAction<SubCanvasState | null>>
  onExit: () => void
  onPin: (item: SubCanvasItem) => void
}

export default function SubCanvas({ sub, setSub, onExit, onPin }: Props) {
  const [lightbox, setLightbox] = useState<SubCanvasItem | null>(null)
  const lightboxRef = useRef(lightbox)
  lightboxRef.current = lightbox

  const camera = useCanvasCamera({
    initial: { x: 0, y: 0, scale: 0.8 },
    enabled: () => !lightboxRef.current,
    onItemDrag: (id, dx, dy) =>
      setSub((s) => s && { ...s, items: s.items.map((it) => (it.id === id ? { ...it, x: it.x + dx, y: it.y + dy } : it)) }),
  })

  // Fit the material in view when the sub-canvas opens.
  useEffect(() => {
    camera.fitBounds(contentBounds(sub), { snap: true, maxScale: 1 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (lightboxRef.current) setLightbox(null)
      else onExit()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onExit])

  const changeSort = (mode: SubSortMode) => {
    const next = { ...sub, sortMode: mode, items: layoutItems(sub.items, mode) }
    setSub(next)
    camera.fitBounds(contentBounds(next), { maxScale: 1 })
  }

  const bounds = contentBounds(sub)
  const worldW = Math.max(2800, bounds.x + bounds.w + 400)
  const worldH = Math.max(1900, bounds.y + bounds.h + 400)
  const ordered = [...sub.items].sort((a, b) => a.order - b.order)
  const lh = laneHeight(sub.items)

  return (
    <div className="sub-view canvas-dive-in">
      <div
        ref={camera.viewportRef}
        className={`viewport ${camera.dragging ? 'is-grabbing' : ''} ${camera.spacePan ? 'is-space-pan' : ''}`}
        {...camera.handlers}
      >
        <div ref={camera.gridRef} className="grid-layer" />
        <div ref={camera.worldRef} className="world" style={{ width: worldW, height: worldH }}>
          {sub.items.length === 0 && (
            <div className="sub-empty" role="status">
              <div className="sub-empty-icon" aria-hidden>📄</div>
              <h3>No material here yet</h3>
              <p>Upload a file or add notes to this node, and its pages appear as cards.</p>
            </div>
          )}
          {sub.sortMode === 'category' &&
            LANES.map((lane, i) => (
              <div key={lane} className="lane" style={{ left: laneX(i), top: LANE_TOP, width: LANE_W, height: lh }}>
                <span className="lane-step">Stage {i + 1}</span>
                <span className="lane-name">{lane}</span>
              </div>
            ))}

          {sub.sortMode === 'sequence' && (
            <svg className="edges" width={worldW} height={worldH}>
              <defs>
                <marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" style={{ fill: 'var(--indigo)' }} />
                </marker>
              </defs>
              {ordered.slice(1).map((b, i) => {
                const a = ordered[i]
                const x1 = a.x + CARD_W, y1 = a.y + CARD_H / 2, x2 = b.x, y2 = b.y + CARD_H / 2
                const mx = (x1 + x2) / 2
                return (
                  <path
                    key={b.id}
                    d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2 - 4} ${y2}`}
                    className="flow-edge"
                    markerEnd="url(#flow-arrow)"
                  />
                )
              })}
            </svg>
          )}

          {sub.items.map((it) => (
            <div
              key={it.id}
              className={`sub-card theme-${it.accent}${it.imageUrl ? ' has-page' : ''}`}
              style={{ left: it.x, top: it.y, width: CARD_W, minHeight: CARD_H }}
              onPointerDown={(e) => camera.startItemDrag(it.id, e)}
              onDoubleClick={() => setLightbox(it)}
            >
              {it.imageUrl && (
                <div className="sub-page" style={{ aspectRatio: String(it.aspect ?? 4 / 3) }}>
                  <img src={it.imageUrl} alt={`${it.title} — page ${it.page ?? ''}`} loading="lazy" draggable={false} />
                  {it.isPlaceholder && <span className="sub-page-preview" title="A text preview — the real slide image isn't rendered yet">Preview</span>}
                </div>
              )}
              <span className="sub-badge">{it.badge}</span>
              <h3>{it.title}</h3>
              <p>{it.desc}</p>
              <div className="sub-card-foot">
                <span className="chip">{it.stage}</span>
                {it.fileName && <span className="sub-file">{it.fileName}{it.page ? ` · p.${it.page}` : ''}</span>}
                {sub.scope === 'container' && <span className="sub-source">{it.sourceTitle}</span>}
                <button
                  className="pin-btn"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onPin(it)}
                  title="Pin to main map"
                >
                  📌
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <header className="hud-top">
        <nav className="breadcrumb panel">
          <button className="crumb-back" onClick={onExit}>← Main map</button>
          <span className="crumb-sep">/</span>
          <span>{sub.title}</span>
          <span className="crumb-sep">/</span>
          <strong>{KIND_LABEL[sub.kind]}</strong>
        </nav>
        <div className="segmented panel">
          {(Object.keys(SORT_LABEL) as SubSortMode[]).map((m) => (
            <button key={m} className={sub.sortMode === m ? 'is-active' : ''} onClick={() => changeSort(m)}>
              {SORT_LABEL[m]}
            </button>
          ))}
        </div>
      </header>

      <footer className="hud-bottom">
        <div className="hints panel">
          <kbd>Space</kbd> + move to pan · <kbd>Scroll</kbd> to zoom · drag cards · double-click to open · <kbd>Esc</kbd> back
        </div>
        <ZoomControls
          scale={camera.scale}
          onZoomIn={() => camera.zoomBy(1.25)}
          onZoomOut={() => camera.zoomBy(0.8)}
          onFit={() => camera.fitBounds(contentBounds(sub), { maxScale: 1 })}
        />
      </footer>

      {lightbox && (
        <div className="modal-backdrop" onClick={() => setLightbox(null)}>
          <div
            className={`lightbox panel theme-${lightbox.accent}${lightbox.imageUrl ? ' lightbox-page' : ''}`}
            onClick={(e) => e.stopPropagation()}
            style={lightbox.imageUrl ? { width: `min(90vw, ${Math.round(72 * (lightbox.aspect ?? 4 / 3))}vh)` } : undefined}
          >
            {lightbox.imageUrl && (
              <div className="lightbox-page-img" style={{ aspectRatio: String(lightbox.aspect ?? 4 / 3) }}>
                <img src={lightbox.imageUrl} alt={`${lightbox.title} — page ${lightbox.page ?? ''}`} draggable={false} />
                {lightbox.isPlaceholder && (
                  <div className="lightbox-preview-note" role="note">
                    Text preview · the original {lightbox.fileName ? lightbox.fileName.split('.').pop()?.toUpperCase() : 'slide'} image isn't rendered yet
                  </div>
                )}
              </div>
            )}
            <span className="sub-badge">{lightbox.badge}</span>
            <h2>{lightbox.title}</h2>
            {!lightbox.imageUrl && <p>{lightbox.desc}</p>}
            {lightbox.imageUrl && <p className="lightbox-caption">{lightbox.desc}</p>}
            <div className="lightbox-meta">
              <span className="chip">{lightbox.stage}</span>
              {lightbox.fileName && <span className="muted">{lightbox.fileName}{lightbox.page ? ` · p.${lightbox.page}` : ''}</span>}
              <span className="muted">From: {lightbox.sourceTitle}</span>
            </div>
            <div className="lightbox-actions">
              <button className="btn" onClick={() => setLightbox(null)}>Close</button>
              <button className="btn btn-primary" onClick={() => onPin(lightbox)}>📌 Pin to main map</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
