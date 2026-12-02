import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { SEMANTIC_ZOOM_THRESHOLD } from './camera'
import { isTyping, useCanvasCamera, type Bounds } from './useCanvasCamera'
import RadialWheel, { type WheelTarget } from './RadialWheel'
import SubCanvas, { layoutItems } from './SubCanvas'
import NodeBrief, { type Connection, type SpawnKind } from './NodeBrief'
import ZoomControls from './ZoomControls'
import { buildSubItems, initialGraph, WORLD } from './data'
import { clamp, NODE_H, NODE_W, STATUS_COLOR, STATUS_LABEL, STATUS_ORDER, THEME_COLOR } from './theme'
import type {
  Cluster,
  CollabLayer,
  GraphEdge,
  GraphNode,
  MasteryStatus,
  MaterialKind,
  SubCanvasItem,
  SubCanvasState,
  WheelDirection,
} from './types'

const SLOT_TO_KIND: Record<WheelDirection, MaterialKind | 'shortcut'> = {
  up: 'ppt',
  right: 'photo',
  down: 'notes',
  left: 'shortcut',
}

const SPAWN_META: Record<SpawnKind, { title: string; type: string; edge: string }> = {
  explain: { title: 'Deep dive', type: 'AI Explanation', edge: 'explained by' },
  example: { title: 'Real example', type: 'AI Example', edge: 'example of' },
  analogy: { title: 'Analogy', type: 'AI Analogy', edge: 'analogy of' },
}

interface WheelState {
  at: { x: number; y: number }
  target: WheelTarget
  mode: 'hold' | 'click'
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** Grow a cluster box so a node placed inside it stays inside it. */
function fitClusterToNode(clusters: Cluster[], node: GraphNode): Cluster[] {
  const pad = 50
  return clusters.map((c) => {
    if (c.id !== node.clusterId) return c
    const x = Math.min(c.x, node.x - pad)
    const y = Math.min(c.y, node.y - pad - 30)
    const r = Math.max(c.x + c.w, node.x + NODE_W + pad)
    const b = Math.max(c.y + c.h, node.y + NODE_H + 40 + pad)
    return { ...c, x, y, w: r - x, h: b - y }
  })
}

/** Cubic Bézier between two nodes, attached to the facing sides. */
function edgeGeometry(a: GraphNode, b: GraphNode) {
  let x1: number, y1: number, x2: number, y2: number, c1x: number, c1y: number, c2x: number, c2y: number
  if (b.x > a.x + NODE_W + 20 || b.x + NODE_W + 20 < a.x) {
    const right = b.x > a.x
    x1 = right ? a.x + NODE_W : a.x
    x2 = right ? b.x : b.x + NODE_W
    y1 = a.y + NODE_H / 2
    y2 = b.y + NODE_H / 2
    const k = Math.max(60, Math.abs(x2 - x1) / 2) * (right ? 1 : -1)
    c1x = x1 + k; c1y = y1; c2x = x2 - k; c2y = y2
  } else {
    const down = b.y > a.y
    x1 = a.x + NODE_W / 2
    x2 = b.x + NODE_W / 2
    y1 = down ? a.y + NODE_H : a.y
    y2 = down ? b.y : b.y + NODE_H
    const k = Math.max(50, Math.abs(y2 - y1) / 2) * (down ? 1 : -1)
    c1x = x1; c1y = y1 + k; c2x = x2; c2y = y2 - k
  }
  return {
    d: `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`,
    mid: { x: (x1 + 3 * c1x + 3 * c2x + x2) / 8, y: (y1 + 3 * c1y + 3 * c2y + y2) / 8 },
  }
}

function clusterBounds(clusters: Cluster[]): Bounds {
  const minX = Math.min(...clusters.map((c) => c.x))
  const minY = Math.min(...clusters.map((c) => c.y))
  const maxX = Math.max(...clusters.map((c) => c.x + c.w))
  const maxY = Math.max(...clusters.map((c) => c.y + c.h))
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

export default function App() {
  const [graph, setGraph] = useState(initialGraph)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [briefNodeId, setBriefNodeId] = useState<string | null>(null)
  const [layer, setLayer] = useState<CollabLayer>('personal')
  const [sub, setSub] = useState<SubCanvasState | null>(null)
  const [wheel, setWheel] = useState<WheelState | null>(null)
  const [bloomId, setBloomId] = useState<string | null>(null)
  const [showCoverage, setShowCoverage] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<number>()

  // Latest state for event listeners registered once.
  const live = useRef({ graph, sub, wheel, selectedNodeId, briefNodeId })
  live.current = { graph, sub, wheel, selectedNodeId, briefNodeId }

  const camera = useCanvasCamera({
    initial: { x: 40, y: 60, scale: 0.5 },
    enabled: () => !live.current.sub && !live.current.wheel,
    onItemDrag: (id, dx, dy) =>
      setGraph((g) => ({
        ...g,
        nodes: g.nodes.map((n) =>
          n.id === id ? { ...n, x: clamp(n.x + dx, 40, 2920), y: clamp(n.y + dy, 40, 2060) } : n,
        ),
      })),
  })
  const { focusOn, fitBounds } = camera

  useEffect(() => {
    fitBounds(clusterBounds(initialGraph.clusters), { snap: true, pad: 90 })
  }, [fitBounds])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 2400)
  }, [])

  const effectiveStatus = useCallback(
    (n: GraphNode): MasteryStatus => (layer === 'team' ? n.teamStatus ?? 'new' : n.status),
    [layer],
  )

  const bloom = (id: string) => {
    setBloomId(id)
    window.setTimeout(() => setBloomId((b) => (b === id ? null : b)), 450)
  }

  // ---- mastery & fog of war ----
  const markLearning = useCallback((id: string) => {
    setGraph((g) => {
      const node = g.nodes.find((n) => n.id === id)
      if (!node) return g
      return {
        ...g,
        nodes: g.nodes.map((n) => (n.id === id && n.status === 'new' ? { ...n, status: 'learning' } : n)),
        clusters: g.clusters.map((c) => (c.id === node.clusterId ? { ...c, unlocked: true } : c)),
      }
    })
  }, [])

  const setNodeStatus = useCallback(
    (id: string, status: MasteryStatus) => {
      setGraph((g) => {
        let clusters = g.clusters
        if (status === 'mastered') {
          const downstream = new Set(g.edges.filter((e) => e.from === id).map((e) => e.to))
          const unlock = new Set(g.nodes.filter((n) => downstream.has(n.id)).map((n) => n.clusterId))
          clusters = g.clusters.map((c) => (unlock.has(c.id) ? { ...c, unlocked: true } : c))
        }
        const field = layer === 'team' ? 'teamStatus' : 'status'
        return { ...g, clusters, nodes: g.nodes.map((n) => (n.id === id ? { ...n, [field]: status } : n)) }
      })
    },
    [layer],
  )

  const openBrief = useCallback(
    (id: string) => {
      setSelectedNodeId(id)
      setBriefNodeId(id)
      markLearning(id)
      bloom(id)
    },
    [markLearning],
  )

  /** Add a node linked from `parentId`, placed to its right. */
  const addChildNode = useCallback(
    (parentId: string, make: (parent: GraphNode) => Omit<GraphNode, 'id' | 'x' | 'y' | 'clusterId' | 'comments'>, label: string) => {
      const g = live.current.graph
      const parent = g.nodes.find((n) => n.id === parentId)
      if (!parent) return null
      const siblings = g.edges.filter((e) => e.from === parentId).length
      const child: GraphNode = {
        ...make(parent),
        id: `${parentId}-${Date.now().toString(36)}`,
        clusterId: parent.clusterId,
        x: clamp(parent.x + 265, 40, 2920),
        y: clamp(parent.y - 60 + (siblings % 4) * 120, 40, 2060),
        comments: [],
      }
      const edge: GraphEdge = { id: `e-${child.id}`, from: parentId, to: child.id, label }
      setGraph((cur) => ({
        ...cur,
        nodes: [...cur.nodes, child],
        edges: [...cur.edges, edge],
        clusters: fitClusterToNode(cur.clusters, child),
      }))
      return child
    },
    [],
  )

  const spawnChild = useCallback(
    (parentId: string, kind: SpawnKind, snippet?: string) => {
      const meta = SPAWN_META[kind]
      const child = addChildNode(
        parentId,
        (p) => {
          const subject = snippet ? `“${truncate(snippet, 34)}”` : p.title
          return {
            title: `${meta.title}: ${subject}`,
            type: meta.type,
            status: 'learning',
            takeaway: `${meta.title} for ${subject}.`,
            content: `Placeholder answer for ${subject}. Connect a model to generate this from the subgraph context of "${p.title}" (the node, its direct neighbours, and its cluster).`,
          }
        },
        meta.edge,
      )
      if (child) {
        bloom(child.id)
        showToast(`Added “${truncate(child.title, 40)}” to the map`)
      }
    },
    [addChildNode, showToast],
  )

  const pinToMap = useCallback(
    (item: SubCanvasItem) => {
      const child = addChildNode(
        item.sourceNodeId,
        () => ({ title: item.title, type: 'Material', status: 'learning', takeaway: item.desc, content: `${item.badge}. ${item.desc}` }),
        'material of',
      )
      setSub(null)
      if (child) {
        setSelectedNodeId(child.id)
        focusOn(child.x + NODE_W / 2, child.y + NODE_H / 2)
        bloom(child.id)
        showToast('Pinned to the main map')
      }
    },
    [addChildNode, focusOn, showToast],
  )

  // ---- material sub-canvas ----
  const openMaterial = useCallback(
    (target: WheelTarget, kind: MaterialKind) => {
      const g = live.current.graph
      if (target.scope === 'node') {
        const node = g.nodes.find((n) => n.id === target.id)
        if (!node) return
        setSub({
          nodeId: node.id, scope: 'node', title: node.title, kind, sortMode: 'sequence',
          items: layoutItems(buildSubItems(node, kind), 'sequence'),
        })
        return
      }
      const children = g.nodes.filter((n) => n.clusterId === target.id)
      if (children.length === 0) return showToast('This box has no nodes yet')
      const items = children.flatMap((n) => buildSubItems(n, kind)).map((it, i) => ({ ...it, order: i }))
      setSub({
        nodeId: target.id, scope: 'container', title: `${target.label} · all ${children.length} nodes`, kind,
        sortMode: 'sequence', items: layoutItems(items, 'sequence'),
      })
    },
    [showToast],
  )

  const handleWheelSelect = useCallback(
    (target: WheelTarget, direction: WheelDirection) => {
      const kind = SLOT_TO_KIND[direction]
      if (kind !== 'shortcut') return openMaterial(target, kind)
      if (target.scope === 'node') return openBrief(target.id)
      // Box: open the brief of the first node that isn't mastered yet.
      const g = live.current.graph
      const inBox = g.nodes.filter((n) => n.clusterId === target.id)
      const next = inBox.find((n) => n.status !== 'mastered') ?? inBox[0]
      if (next) openBrief(next.id)
    },
    [openMaterial, openBrief],
  )

  // ---- radial wheel ----
  const wheelTargetForNode = (n: GraphNode): WheelTarget => {
    const c = live.current.graph.clusters.find((cl) => cl.id === n.clusterId)!
    return { scope: 'node', id: n.id, label: n.title, sublabel: n.type, theme: c.theme }
  }

  /** Option A: node under the cursor → node wheel; empty space in a box → box wheel. */
  const openWheelAt = useCallback((x: number, y: number, mode: 'hold' | 'click') => {
    const g = live.current.graph
    let target: WheelTarget | null = null
    if (mode === 'hold') {
      const el = document.elementFromPoint(x, y)
      if (el?.closest('.panel')) return
      const nodeId = el?.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
      const clusterId = el?.closest<HTMLElement>('[data-cluster-id]')?.dataset.clusterId
      const node = nodeId ? g.nodes.find((n) => n.id === nodeId) : undefined
      const cluster = clusterId ? g.clusters.find((c) => c.id === clusterId) : undefined
      if (node) target = wheelTargetForNode(node)
      else if (cluster) {
        const count = g.nodes.filter((n) => n.clusterId === cluster.id).length
        target = { scope: 'container', id: cluster.id, label: cluster.name, sublabel: `${count} nodes`, theme: cluster.theme }
      }
    }
    if (!target) {
      const sel = g.nodes.find((n) => n.id === live.current.selectedNodeId)
      if (sel) target = wheelTargetForNode(sel)
    }
    if (!target) return showToast('Hover a node or a box, then hold Shift')
    setWheel({ at: { x, y }, target, mode })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showToast])

  // Shift opens the wheel, Esc closes panels.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTyping() || live.current.sub || live.current.wheel) return
      if (e.key === 'Shift' && !e.repeat) {
        openWheelAt(camera.mouseRef.current.x, camera.mouseRef.current.y, 'hold')
      } else if (e.key === 'Escape') {
        setBriefNodeId(null)
        setShowCoverage(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openWheelAt, camera.mouseRef])

  // ---- guided path (spec 5.1) ----
  const continueLearning = () => {
    const g = graph
    const st = (n: GraphNode) => effectiveStatus(n)
    const prereqsMet = (n: GraphNode) =>
      g.edges
        .filter((e) => e.to === n.id && e.label === 'prerequisite of')
        .every((e) => {
          const from = g.nodes.find((m) => m.id === e.from)
          return !from || st(from) === 'mastered'
        })
    const next =
      g.nodes.find((n) => st(n) === 'review') ??
      g.nodes.find((n) => st(n) === 'learning') ??
      g.nodes.find((n) => st(n) === 'new' && prereqsMet(n))
    if (!next) return showToast('Everything here is mastered 🎉')
    setSelectedNodeId(next.id)
    focusOn(next.x + NODE_W / 2, next.y + NODE_H / 2, 1)
    bloom(next.id)
    showToast(`Next up: ${next.title} (${STATUS_LABEL[st(next)].toLowerCase()})`)
  }

  // ---- derived ----
  const detailed = camera.scale >= SEMANTIC_ZOOM_THRESHOLD
  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes])

  const coverage = useMemo(() => {
    const pct = (nodes: GraphNode[]) =>
      nodes.length ? Math.round((nodes.filter((n) => effectiveStatus(n) === 'mastered').length / nodes.length) * 100) : 0
    return {
      total: pct(graph.nodes),
      perCluster: graph.clusters.map((c) => {
        const nodes = graph.nodes.filter((n) => n.clusterId === c.id)
        return { cluster: c, pct: pct(nodes), done: nodes.filter((n) => effectiveStatus(n) === 'mastered').length, count: nodes.length }
      }),
    }
  }, [graph, effectiveStatus])

  const briefNode = briefNodeId ? nodeById.get(briefNodeId) : undefined
  const briefConnections: Connection[] = briefNode
    ? graph.edges.flatMap((e): Connection[] => {
        if (e.to === briefNode.id && nodeById.get(e.from)) return [{ node: nodeById.get(e.from)!, label: e.label, direction: 'in' }]
        if (e.from === briefNode.id && nodeById.get(e.to)) return [{ node: nodeById.get(e.to)!, label: e.label, direction: 'out' }]
        return []
      })
    : []

  const layerLabel = layer === 'personal' ? 'Personal layer' : 'Team layer'

  return (
    <div className="app">
      <div className={`main-view ${sub ? 'is-hidden' : ''}`}>
        <div
          ref={camera.viewportRef}
          className={`viewport ${camera.dragging ? 'is-grabbing' : ''} ${camera.spacePan ? 'is-space-pan' : ''}`}
          {...camera.handlers}
          onClick={(e) => {
            if (camera.wasDragged()) return
            const t = e.target as HTMLElement
            if (!t.closest('[data-node-id]')) setSelectedNodeId(null)
          }}
        >
          <div ref={camera.gridRef} className="grid-layer" />
          <div
            ref={camera.worldRef}
            className={`world ${detailed ? 'is-detailed' : 'is-overview'}`}
            style={{ width: WORLD.w, height: WORLD.h }}
          >
            {graph.clusters.map((c) => {
              const cov = coverage.perCluster.find((p) => p.cluster.id === c.id)!
              return (
                <div
                  key={c.id}
                  data-cluster-id={c.id}
                  className={`cluster ${c.unlocked ? '' : 'is-locked'}`}
                  style={{ left: c.x, top: c.y, width: c.w, height: c.h, '--c': THEME_COLOR[c.theme] } as CSSProperties}
                >
                  <div className="cluster-label">
                    <span className="cluster-dot" />
                    <span className="cluster-name">{c.name}</span>
                    <span className="cluster-progress">{cov.done}/{cov.count}</span>
                    {!c.unlocked && <span className="cluster-lock">🔒 Locked</span>}
                  </div>
                </div>
              )
            })}

            <svg className="edges" width={WORLD.w} height={WORLD.h}>
              <defs>
                <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" fill="#475569" />
                </marker>
                <marker id="arrow-hi" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" fill="#34d399" />
                </marker>
              </defs>
              {graph.edges.map((e) => {
                const a = nodeById.get(e.from)
                const b = nodeById.get(e.to)
                if (!a || !b) return null
                const hi = selectedNodeId === e.from || selectedNodeId === e.to
                const { d, mid } = edgeGeometry(a, b)
                return (
                  <g key={e.id} className={`edge ${hi ? 'is-highlighted' : ''}`}>
                    <path
                      d={d}
                      strokeDasharray={e.label === 'example of' ? '7 6' : undefined}
                      markerEnd={`url(#${hi ? 'arrow-hi' : 'arrow'})`}
                    />
                    {detailed && (
                      <foreignObject x={mid.x - 70} y={mid.y - 13} width={140} height={26}>
                        <div className="edge-pill">{e.label}</div>
                      </foreignObject>
                    )}
                  </g>
                )
              })}
            </svg>

            {graph.nodes.map((n) => {
              const cluster = graph.clusters.find((c) => c.id === n.clusterId)
              const status = effectiveStatus(n)
              const selected = selectedNodeId === n.id
              return (
                <div
                  key={n.id}
                  data-node-id={n.id}
                  className={[
                    'node',
                    selected && 'is-selected',
                    cluster && !cluster.unlocked && 'fog-node',
                    bloomId === n.id && 'node-bloom',
                  ].filter(Boolean).join(' ')}
                  style={{ left: n.x, top: n.y, width: NODE_W, '--status': STATUS_COLOR[status] } as CSSProperties}
                  onPointerDown={(e) => camera.startItemDrag(n.id, e)}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (!camera.wasDragged()) setSelectedNodeId(n.id)
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    openBrief(n.id)
                  }}
                >
                  <div className="node-head">
                    <span className="node-status" title={STATUS_LABEL[status]} />
                    <span className="node-type">{n.type}</span>
                    {detailed && n.comments.length > 0 && <span className="node-comments">💬 {n.comments.length}</span>}
                  </div>
                  <div className="node-title">{n.title}</div>
                  {detailed && <div className="node-takeaway">{n.takeaway}</div>}
                  {detailed && selected && <div className="node-hint">Double-click for brief · hold Shift for wheel</div>}
                </div>
              )
            })}
          </div>
        </div>

        <header className="hud-top">
          <div className="brand panel">
            <span className="brand-mark" />
            Kanvas Ilmu
          </div>
          <button className="coverage panel" onClick={() => setShowCoverage((v) => !v)}>
            <svg width="34" height="34" viewBox="0 0 36 36" className="ring">
              <circle cx="18" cy="18" r="15" className="ring-track" />
              <circle
                cx="18" cy="18" r="15" className="ring-fill"
                strokeDasharray={`${(coverage.total / 100) * 94.25} 94.25`}
              />
            </svg>
            <span className="coverage-text">
              <strong>{coverage.total}% covered</strong>
              <small>of this syllabus · {layerLabel.toLowerCase()}</small>
            </span>
          </button>
          <div className="hud-actions">
            <button className="btn btn-primary panel" onClick={continueLearning}>🧭 Continue learning</button>
            <div className="segmented panel">
              <button className={layer === 'personal' ? 'is-active' : ''} onClick={() => setLayer('personal')}>Personal</button>
              <button className={layer === 'team' ? 'is-active' : ''} onClick={() => setLayer('team')}>Team</button>
            </div>
          </div>
        </header>

        {showCoverage && (
          <div className="coverage-pop panel">
            <h4>Coverage by box</h4>
            {coverage.perCluster.map(({ cluster, pct, done, count }) => (
              <div key={cluster.id} className="cov-row">
                <span className="cov-name">{cluster.name}</span>
                <div className="cov-bar">
                  <div style={{ width: `${pct}%`, background: THEME_COLOR[cluster.theme] }} />
                </div>
                <span className="cov-num">{done}/{count}</span>
              </div>
            ))}
            <div className="legend">
              {STATUS_ORDER.map((s) => (
                <span key={s}><i style={{ background: STATUS_COLOR[s] }} />{STATUS_LABEL[s]}</span>
              ))}
            </div>
          </div>
        )}

        <footer className="hud-bottom">
          <div className="hints panel">
            <kbd>Space</kbd> + move to pan · <kbd>Scroll</kbd> to zoom · <kbd>Shift</kbd> over a node or box for the wheel
          </div>
          <button
            className="btn wheel-btn panel"
            onClick={(e) => openWheelAt(e.clientX, e.clientY - 160, 'click')}
          >
            🎒 Wheel
          </button>
          <ZoomControls
            scale={camera.scale}
            onZoomIn={() => camera.zoomBy(1.25)}
            onZoomOut={() => camera.zoomBy(0.8)}
            onFit={() => fitBounds(clusterBounds(graph.clusters), { pad: 90 })}
          />
        </footer>

        {briefNode && (
          <NodeBrief
            node={briefNode}
            cluster={graph.clusters.find((c) => c.id === briefNode.clusterId)!}
            status={effectiveStatus(briefNode)}
            layerLabel={layerLabel}
            connections={briefConnections}
            onClose={() => setBriefNodeId(null)}
            onSetStatus={(s) => setNodeStatus(briefNode.id, s)}
            onSpawn={(kind, snippet) => spawnChild(briefNode.id, kind, snippet)}
            onAddComment={(text) =>
              setGraph((g) => ({
                ...g,
                nodes: g.nodes.map((n) =>
                  n.id === briefNode.id ? { ...n, comments: [...n.comments, { author: 'You', text }] } : n,
                ),
              }))
            }
            onFocusNode={(id) => {
              const n = nodeById.get(id)
              if (!n) return
              focusOn(n.x + NODE_W / 2, n.y + NODE_H / 2)
              openBrief(id)
            }}
          />
        )}
      </div>

      {sub && <SubCanvas sub={sub} setSub={setSub} onExit={() => setSub(null)} onPin={pinToMap} />}

      {wheel && (
        <RadialWheel
          openAt={wheel.at}
          target={wheel.target}
          mode={wheel.mode}
          onSelect={(dir) => handleWheelSelect(wheel.target, dir)}
          onClose={() => setWheel(null)}
        />
      )}

      {toast && <div className="toast panel">{toast}</div>}
    </div>
  )
}
