import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  applyFling,
  applyWheelZoom,
  cameraTransform,
  createCamera,
  createWheelMomentum,
  screenToWorld,
  SEMANTIC_ZOOM_THRESHOLD,
  stepCamera,
  type CameraState,
} from './camera'
import RadialWheel, { type WheelTarget } from './RadialWheel'
import { buildSubItems, initialGraph, WORLD } from './data'
import type {
  CollabLayer,
  GraphNode,
  MasteryStatus,
  MaterialKind,
  SubCanvasState,
  WheelDirection,
} from './types'

const STATUS_COLOR: Record<MasteryStatus, string> = {
  belum: '#9ca3af',
  belajar: '#f59e0b',
  paham: '#059669',
  ulang: '#f43f5e',
}

const SLOT_TO_KIND: Record<WheelDirection, MaterialKind | 'shortcut'> = {
  up: 'ppt',
  right: 'photo',
  down: 'notes',
  left: 'shortcut',
}

export default function App() {
  const [graph, setGraph] = useState(initialGraph)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [briefNodeId, setBriefNodeId] = useState<string | null>(null)
  const [layer, setLayer] = useState<CollabLayer>('pribadi')
  const [sub, setSub] = useState<SubCanvasState | null>(null)
  const [subTitle, setSubTitle] = useState('')
  const [wheel, setWheel] = useState<{ at: { x: number; y: number }; target: WheelTarget } | null>(null)
  const [spacePan, setSpacePan] = useState(false)
  const [, forceRender] = useState(0)

  const camRef = useRef<CameraState>(createCamera(60, 40, 0.6))
  const momRef = useRef(createWheelMomentum())
  const viewportRef = useRef<HTMLDivElement>(null)
  const worldRef = useRef<HTMLDivElement>(null)

  const drag = useRef({
    active: false,
    lastX: 0,
    lastY: 0,
    lastT: 0,
    moved: false,
    pauseT: 0,
  })
  const nodeDrag = useRef<{ id: string; active: boolean } | null>(null)
  const spacePanRef = useRef(false)

  const effectiveStatus = useCallback(
    (n: GraphNode): MasteryStatus =>
      layer === 'kelompok' ? n.teamStatus ?? n.status : n.status,
    [layer],
  )

  // ---- rAF camera loop ----
  useEffect(() => {
    let raf = 0
    const loop = () => {
      const cam = camRef.current
      stepCamera(cam, {
        dragging: drag.current.active || spacePanRef.current,
        zooming: Math.abs(cam.targetScale - cam.scale) > 0.0005,
      })
      if (worldRef.current) {
        worldRef.current.style.transform = cameraTransform(cam)
      }
      forceRender((v) => (v + 1) % 1000000)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [])

  // ---- Space keybind: pan without holding the mouse ----
  useEffect(() => {
    const isTyping = () => {
      const el = document.activeElement
      return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTyping()) return
      if (e.code === 'Space' && !spacePanRef.current) {
        e.preventDefault()
        spacePanRef.current = true
        setSpacePan(true)
      }
      if (e.key === 'Shift' && !wheel) {
        openWheelAtCursor()
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spacePanRef.current = false
        setSpacePan(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wheel])

  // Space-pan: move camera by tracking the mouse while Space is held.
  const lastMouse = useRef({ x: 0, y: 0 })
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const prev = lastMouse.current
      lastMouse.current = { x: e.clientX, y: e.clientY }
      if (spacePanRef.current) {
        const cam = camRef.current
        cam.targetX += e.clientX - prev.x
        cam.targetY += e.clientY - prev.y
      }
    }
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [])

  // ---- wheel open logic (Option A: node under cursor vs cluster box) ----
  const openWheelAtCursor = useCallback(() => {
    const { x: cxs, y: cys } = lastMouse.current
    const cam = camRef.current
    const world = screenToWorld(cam, cxs, cys)

    // node hit test
    const hitNode = graph.nodes.find(
      (n) => Math.abs(n.x + 85 - world.x) < 95 && Math.abs(n.y + 45 - world.y) < 50,
    )
    if (hitNode) {
      const cluster = graph.clusters.find((c) => c.id === hitNode.clusterId)!
      setWheel({
        at: { x: cxs, y: cys },
        target: { scope: 'node', id: hitNode.id, label: hitNode.title, theme: cluster.theme },
      })
      return
    }
    // cluster box hit test (empty space inside a box)
    const hitCluster = graph.clusters.find(
      (c) => world.x >= c.x && world.x <= c.x + c.w && world.y >= c.y && world.y <= c.y + c.h,
    )
    if (hitCluster) {
      setWheel({
        at: { x: cxs, y: cys },
        target: { scope: 'container', id: hitCluster.id, label: hitCluster.name, theme: hitCluster.theme },
      })
    }
  }, [graph])

  const handleWheelSelect = useCallback(
    (direction: WheelDirection) => {
      if (!wheel) return
      const kind = SLOT_TO_KIND[direction]
      if (kind === 'shortcut') {
        if (wheel.target.scope === 'node') {
          setSelectedNodeId(wheel.target.id)
          setBriefNodeId(wheel.target.id)
          markLearning(wheel.target.id)
        }
        return
      }
      if (wheel.target.scope === 'node') {
        const node = graph.nodes.find((n) => n.id === wheel.target.id)!
        setSub({ nodeId: node.id, kind, sortMode: 'sequence', items: buildSubItems(node.id, node.title, kind) })
        setSubTitle(node.title)
      } else {
        // container: aggregate all child nodes' content for this kind into one canvas
        const children = graph.nodes.filter((n) => n.clusterId === wheel.target.id)
        const items = children.flatMap((n) => buildSubItems(n.id, n.title, kind))
        items.forEach((it, i) => {
          it.order = i
          it.x = 380 + i * 320
          it.y = 300 + (i % 2) * 120
        })
        setSub({ nodeId: wheel.target.id, kind, sortMode: 'sequence', items })
        setSubTitle(`${wheel.target.label} (gabungan ${children.length} node)`)
      }
    },
    [wheel, graph],
  )

  // ---- node mastery helpers ----
  const markLearning = useCallback((id: string) => {
    setGraph((g) => ({
      ...g,
      nodes: g.nodes.map((n) => (n.id === id && n.status === 'belum' ? { ...n, status: 'belajar' } : n)),
      clusters: g.clusters.map((c) => {
        const node = g.nodes.find((n) => n.id === id)
        return node && c.id === node.clusterId ? { ...c, unlocked: true } : c
      }),
    }))
  }, [])

  const setNodeStatus = useCallback((id: string, status: MasteryStatus) => {
    setGraph((g) => {
      const node = g.nodes.find((n) => n.id === id)
      let clusters = g.clusters
      if (status === 'paham' && node) {
        const downstream = g.edges.filter((e) => e.from === id).map((e) => e.to)
        const unlockIds = new Set(
          g.nodes.filter((n) => downstream.includes(n.id)).map((n) => n.clusterId),
        )
        clusters = g.clusters.map((c) => (unlockIds.has(c.id) ? { ...c, unlocked: true } : c))
      }
      return {
        ...g,
        nodes: g.nodes.map((n) => (n.id === id ? { ...n, status } : n)),
        clusters,
      }
    })
  }, [])

  // ---- viewport interaction ----
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || spacePanRef.current) return
    const cam = camRef.current
    cam.vx = 0
    cam.vy = 0
    drag.current = { active: true, lastX: e.clientX, lastY: e.clientY, lastT: performance.now(), moved: false, pauseT: performance.now() }
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current.active) return
    const cam = camRef.current
    const now = performance.now()
    const dx = e.clientX - drag.current.lastX
    const dy = e.clientY - drag.current.lastY
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.current.moved = true

    if (nodeDrag.current?.active) {
      const id = nodeDrag.current.id
      setGraph((g) => ({
        ...g,
        nodes: g.nodes.map((n) =>
          n.id === id
            ? {
                ...n,
                x: Math.min(2920, Math.max(40, n.x + dx / cam.scale)),
                y: Math.min(2060, Math.max(40, n.y + dy / cam.scale)),
              }
            : n,
        ),
      }))
    } else {
      cam.targetX += dx
      cam.targetY += dy
    }

    drag.current.lastX = e.clientX
    drag.current.lastY = e.clientY
    drag.current.pauseT = now
    drag.current.lastT = now
  }

  const onPointerUp = (e: React.PointerEvent) => {
    const cam = camRef.current
    const now = performance.now()
    if (drag.current.active && !nodeDrag.current?.active) {
      const pause = now - drag.current.pauseT
      const dt = Math.max(1, now - drag.current.lastT)
      applyFling(cam, e.movementX, e.movementY, dt, pause)
    }
    drag.current.active = false
    nodeDrag.current = null
  }

  const onWheelZoom = (e: React.WheelEvent) => {
    applyWheelZoom(camRef.current, e.deltaY, e.clientX, e.clientY, momRef.current, performance.now())
  }

  const cam = camRef.current
  const detailed = cam.scale >= SEMANTIC_ZOOM_THRESHOLD

  const coverage = useMemo(() => {
    const total = graph.nodes.length || 1
    const paham = graph.nodes.filter((n) => effectiveStatus(n) === 'paham').length
    return Math.round((paham / total) * 100)
  }, [graph.nodes, effectiveStatus])

  const nodeById = (id: string) => graph.nodes.find((n) => n.id === id)
  const briefNode = briefNodeId ? nodeById(briefNodeId) : null

  // ---- sub-canvas render ----
  if (sub) {
    const sorted = sortSub(sub)
    return (
      <div className="app sub-canvas canvas-dive-in">
        <div className="breadcrumb">
          <button onClick={() => setSub(null)}>← Peta Utama</button>
          <span>/ {subTitle}</span>
          <span>/ {sub.kind === 'ppt' ? 'PPT' : sub.kind === 'photo' ? 'Diagram' : 'Catatan'}</span>
        </div>
        <div className="sub-toolbar">
          {(['sequence', 'grid', 'category'] as const).map((m) => (
            <button
              key={m}
              className={sub.sortMode === m ? 'active' : ''}
              onClick={() => setSub({ ...sub, sortMode: m })}
            >
              {m === 'sequence' ? '🔢 Urutan Alur' : m === 'grid' ? '⊞ Grid Rapi' : '🏷️ Per Tahap'}
            </button>
          ))}
        </div>
        <div className="sub-stage">
          {sorted.map((it) => (
            <div key={it.id} className={`sub-card theme-${it.accent}`} style={{ left: it.x, top: it.y }}>
              <div className="sub-badge">{it.badge}</div>
              <div className="sub-title">{it.title}</div>
              <div className="sub-desc">{it.desc}</div>
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="app">
      {/* HUD */}
      <div className="hud-top">
        <div className="brand">Kanvas Ilmu</div>
        <div className="coverage">
          <div className="coverage-bar"><div style={{ width: `${coverage}%` }} /></div>
          <span>{coverage}% Cakupan Materi <small>terhadap kerangka ini</small></span>
        </div>
        <button className="layer-toggle" onClick={() => setLayer((l) => (l === 'pribadi' ? 'kelompok' : 'pribadi'))}>
          {layer === 'pribadi' ? 'Layer Pribadi' : 'Layer Kelompok'}
        </button>
      </div>

      <div
        ref={viewportRef}
        className={`viewport ${drag.current.active ? 'grabbing' : ''} ${spacePan ? 'space-pan' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
        onWheel={onWheelZoom}
      >
        <div ref={worldRef} className="world" style={{ width: WORLD.w, height: WORLD.h }}>
          {/* clusters */}
          {graph.clusters.map((c) => (
            <div
              key={c.id}
              className={`cluster theme-${c.theme} ${c.unlocked ? '' : 'fog-node'}`}
              style={{ left: c.x, top: c.y, width: c.w, height: c.h }}
            >
              <span className="cluster-name">{c.name}</span>
            </div>
          ))}

          {/* edges */}
          <svg className="edges" width={WORLD.w} height={WORLD.h}>
            {graph.edges.map((e) => {
              const a = nodeById(e.from)
              const b = nodeById(e.to)
              if (!a || !b) return null
              const highlight = selectedNodeId === e.from || selectedNodeId === e.to
              const x1 = a.x + 85, y1 = a.y + 45, x2 = b.x + 85, y2 = b.y + 45
              const mx = (x1 + x2) / 2
              const dashed = e.label === 'contoh dari'
              return (
                <g key={e.id}>
                  <path
                    d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                    fill="none"
                    stroke={highlight ? '#059669' : '#cbd5e1'}
                    strokeWidth={highlight ? 2.5 : 1.5}
                    strokeDasharray={dashed ? '6 5' : undefined}
                  />
                  {detailed && (
                    <foreignObject x={mx - 55} y={(y1 + y2) / 2 - 12} width={110} height={24}>
                      <div className="edge-pill">{e.label}</div>
                    </foreignObject>
                  )}
                </g>
              )
            })}
          </svg>

          {/* nodes */}
          {graph.nodes.map((n) => {
            const cluster = graph.clusters.find((c) => c.id === n.clusterId)!
            const status = effectiveStatus(n)
            return (
              <div
                key={n.id}
                className={`node ${selectedNodeId === n.id ? 'selected' : ''} ${cluster.unlocked ? '' : 'fog-node'}`}
                style={{
                  left: n.x,
                  top: n.y,
                  borderColor: STATUS_COLOR[status],
                  boxShadow: selectedNodeId === n.id ? `0 0 0 3px ${STATUS_COLOR[status]}44` : undefined,
                }}
                onPointerDown={(e) => {
                  e.stopPropagation()
                  if (spacePanRef.current) return
                  nodeDrag.current = { id: n.id, active: true }
                  drag.current = { active: true, lastX: e.clientX, lastY: e.clientY, lastT: performance.now(), moved: false, pauseT: performance.now() }
                }}
                onClick={(e) => {
                  e.stopPropagation()
                  if (!drag.current.moved) setSelectedNodeId(n.id)
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  setSelectedNodeId(n.id)
                  setBriefNodeId(n.id)
                  markLearning(n.id)
                }}
              >
                <div className="node-ring" style={{ background: STATUS_COLOR[status] }} />
                <div className="node-title">{n.title}</div>
                {detailed && <div className="node-type">{n.type}</div>}
                {detailed && <div className="node-takeaway">{n.takeaway}</div>}
                {detailed && n.comments.length > 0 && <div className="node-comments">💬 {n.comments.length}</div>}
              </div>
            )
          })}
        </div>
      </div>

      {/* bottom HUD */}
      <div className="hud-bottom">
        <button onClick={openWheelAtCursor}>🎒 Wheel (Shift)</button>
        <span className="hint">Hold <b>Space</b> + move mouse to pan · Scroll to zoom · Shift over node/box for wheel</span>
      </div>

      {/* radial wheel */}
      {wheel && (
        <RadialWheel
          openAt={wheel.at}
          target={wheel.target}
          onSelect={handleWheelSelect}
          onClose={() => setWheel(null)}
        />
      )}

      {/* node brief inspector */}
      {briefNode && (
        <div className="brief-backdrop" onClick={() => setBriefNodeId(null)}>
          <div className="brief" onClick={(e) => e.stopPropagation()}>
            <div className="brief-head">
              <h2>{briefNode.title}</h2>
              <span className="brief-type">{briefNode.type}</span>
              <button className="brief-close" onClick={() => setBriefNodeId(null)}>✕</button>
            </div>
            <p className="brief-takeaway">{briefNode.takeaway}</p>
            <p className="selectable-text">{briefNode.content}</p>
            <div className="brief-status">
              {(['belum', 'belajar', 'paham', 'ulang'] as MasteryStatus[]).map((s) => (
                <button
                  key={s}
                  className={effectiveStatus(briefNode) === s ? 'active' : ''}
                  style={{ borderColor: STATUS_COLOR[s] }}
                  onClick={() => setNodeStatus(briefNode.id, s)}
                >
                  {s}
                </button>
              ))}
            </div>
            <div className="brief-shortcuts">
              <span>AI Shortcut:</span>
              <button onClick={() => spawnChild(briefNode.id, 'jelaskan')}>/jelaskan dalam</button>
              <button onClick={() => spawnChild(briefNode.id, 'contoh')}>/contoh nyata</button>
              <button onClick={() => spawnChild(briefNode.id, 'analogi')}>/analogi santai</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )

  function spawnChild(parentId: string, kind: 'jelaskan' | 'contoh' | 'analogi') {
    setGraph((g) => {
      const parent = g.nodes.find((n) => n.id === parentId)!
      const id = `${parentId}-${kind}-${Date.now()}`
      const labelMap = { jelaskan: 'dijelaskan oleh', contoh: 'contoh dari', analogi: 'analogi dari' }
      const titleMap = { jelaskan: 'Penjelasan Mendalam', contoh: 'Contoh Nyata', analogi: 'Analogi Santai' }
      const child: GraphNode = {
        id,
        clusterId: parent.clusterId,
        title: `${titleMap[kind]}: ${parent.title}`,
        type: kind === 'contoh' ? 'Contoh AI' : kind === 'analogi' ? 'Analogi AI' : 'Konsep Inti',
        status: 'belajar',
        x: parent.x + 265,
        y: parent.y + 80,
        takeaway: `${titleMap[kind]} untuk ${parent.title}.`,
        content: `(AI) ${titleMap[kind]} dibuat dari konteks subgraf "${parent.title}".`,
        comments: [],
      }
      return {
        ...g,
        nodes: [...g.nodes, child],
        edges: [...g.edges, { id: `edge-${id}`, from: parentId, to: id, label: labelMap[kind] }],
      }
    })
  }
}

function sortSub(sub: SubCanvasState) {
  const items = [...sub.items]
  if (sub.sortMode === 'sequence') {
    return items
      .sort((a, b) => a.order - b.order)
      .map((it, i) => ({ ...it, x: 380 + i * 320, y: 300 + (i % 2) * 90 }))
  }
  if (sub.sortMode === 'grid') {
    return items.map((it, i) => ({ ...it, x: 380 + (i % 2) * 360, y: 220 + Math.floor(i / 2) * 230 }))
  }
  // category swimlanes
  const lanes = { Input: 0, 'Konsep Inti': 1, Output: 2 }
  const counters = { Input: 0, 'Konsep Inti': 0, Output: 0 }
  return items.map((it) => {
    const lane = lanes[it.stage]
    const row = counters[it.stage]++
    return { ...it, x: 300 + lane * 420, y: 240 + row * 170 }
  })
}
