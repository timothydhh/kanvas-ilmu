import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { screenToWorld, SEMANTIC_ZOOM_THRESHOLD } from './camera'
import { isTyping, useCanvasCamera, type Bounds } from './useCanvasCamera'
import RadialWheel, { type WheelTarget } from './RadialWheel'
import SubCanvas, { layoutItems } from './SubCanvas'
import NodeBrief, { type Connection, type SpawnKind } from './NodeBrief'
import ZoomControls from './ZoomControls'
import { buildSubItems, demoComments, demoProgress, demoTeamProgress, WORLD } from './data'
import { demoBoard } from './shared/fixtures/demoBoard'
import type { Op } from './shared/ops'
import type { EdgeLabel, MasteryStatus as SharedMastery } from './shared/types'
import { loadBoardStore, type BoardApi, type BoardStore } from './store/boardStore'
import { createProgressStore, type ProgressStore } from './store/progressStore'
import { createLocalBoardApi } from './store/localBoardApi'
import { setActiveBoardStore, useBoardSnapshot, useProgress } from './store/activeBoard'
import { toViewGraph } from './store/view'
import { createHistory } from './store/history'
import { ContextMenu, useContextMenu, type MenuItem } from './ui/ContextMenu'
import { can } from './settings/permissions'
import { InlineEdit } from './canvas/InlineEdit'
import { QuickLook } from './canvas/QuickLook'
import { Toolbar } from './canvas/Toolbar'
import { PLACE_TOOLS, TOOL_BY_KEY, type Tool } from './canvas/tools'
import { ExpandCard } from './ui/ExpandCard'
import type { Rect } from './ui/expandMath'
import {
  addConnectedNode, addSiblingNode, newNoteAt, BOX_THEMES, deleteBox, deleteNode, duplicateNode, newBoxAt, newNodeAt, recolorBox, renameBox, renameNode,
  type Built,
} from './canvas/boardActions'
import { clamp, NODE_H, NODE_W, STATUS_COLOR, STATUS_LABEL, STATUS_ORDER, THEME_COLOR } from './theme'
import type {
  ViewCluster,
  CollabLayer,
  NodeComment,
  ViewNode,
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

const VOCAB: readonly EdgeLabel[] = ['prerequisite of', 'used in', 'example of', 'part of', 'contrasts with', 'blocks']
/** Shared edge label for display text: vocabulary labels as-is, anything else as a custom label. */
const edgeLabelFor = (text: string) =>
  (VOCAB as readonly string[]).includes(text) ? { label: text as EdgeLabel } : { label: 'custom' as const, customLabel: text }
const newId = () => crypto.randomUUID()

/** Grow a cluster box so a node placed inside it stays inside it. */
function fitClusterToNode(clusters: ViewCluster[], node: ViewNode): ViewCluster[] {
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
function edgeGeometry(a: ViewNode, b: ViewNode) {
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

function clusterBounds(clusters: ViewCluster[]): Bounds {
  const minX = Math.min(...clusters.map((c) => c.x))
  const minY = Math.min(...clusters.map((c) => c.y))
  const maxX = Math.max(...clusters.map((c) => c.x + c.w))
  const maxY = Math.max(...clusters.map((c) => c.y + c.h))
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

interface CanvasProps {
  store: BoardStore
  progressStore: ProgressStore
  team: Record<string, SharedMastery>
  initialComments: Record<string, NodeComment[]>
  /** The viewer's role allows editing the board. Viewers and commenters get no editing actions. */
  canEdit: boolean
  /** Fly to this node and select it (global search opens /board/:id?node=ID). Unknown ids are ignored. */
  focusNodeId?: string
}

type CtxTarget =
  | { kind: 'node'; id: string }
  | { kind: 'box'; id: string; at: { x: number; y: number } }
  | { kind: 'canvas'; at: { x: number; y: number } }

function BoardCanvas({ store, progressStore, team, initialComments, canEdit, focusNodeId }: CanvasProps) {
  const snapshot = useBoardSnapshot(store)
  const progress = useProgress(progressStore)
  const [comments, setComments] = useState(initialComments)
  const ctx = useContextMenu<CtxTarget>()
  /** The node title or box name being edited in place. */
  const [editing, setEditing] = useState<{ kind: 'node' | 'box'; id: string } | null>(null)
  /** Live positions while a node is dragged. Committed as one move_nodes batch on release. */
  const [dragPos, setDragPos] = useState<ReadonlyMap<string, { x: number; y: number }>>(new Map())
  const graph = useMemo(() => toViewGraph(snapshot, progress, team, comments, dragPos), [snapshot, progress, team, comments, dragPos])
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
  const [tool, setTool] = useState<Tool>('select')
  /** The box being drawn with the Box tool (world coordinates). */
  const [boxDraft, setBoxDraft] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const boxStart = useRef<{ x: number; y: number } | null>(null)
  /** Quick Look: the node shown full size, and the rect it grows from. */
  const [look, setLook] = useState<{ id: string; from: Rect | null } | null>(null)

  const live = useRef({ graph, sub, wheel, selectedNodeId, briefNodeId, dragPos, look, tool })
  live.current = { graph, sub, wheel, selectedNodeId, briefNodeId, dragPos, look, tool }

  const camera = useCanvasCamera({
    initial: { x: 40, y: 60, scale: 0.5 },
    enabled: () => !live.current.sub && !live.current.wheel && !live.current.look,
    onSpaceTap: () => {
      const id = live.current.selectedNodeId
      if (id) openLookRef.current(id)
    },
    onItemDrag: (id, dx, dy) =>
      setDragPos((prev) => {
        const cur = prev.get(id) ?? live.current.graph.nodes.find((n) => n.id === id)
        if (!cur) return prev
        return new Map(prev).set(id, { x: clamp(cur.x + dx, 40, 2920), y: clamp(cur.y + dy, 40, 2060) })
      }),
    onItemDragEnd: (id, moved) => {
      const pos = live.current.dragPos.get(id)
      const node = snapshot0.current.nodes.find((n) => n.id === id)
      if (moved && pos && node && (pos.x !== node.x || pos.y !== node.y)) {
        const r = store.commit([{ op: 'move_nodes', moves: [{ id, x: pos.x, y: pos.y }] }])
        if (!r.ok) showToastRef.current(`Couldn't move it: ${r.errors[0]?.message}`)
      }
      setDragPos((prev) => {
        if (!prev.has(id)) return prev
        const next = new Map(prev)
        next.delete(id)
        return next
      })
    },
  })
  const { focusOn, fitBounds } = camera
  const snapshot0 = useRef(snapshot)
  snapshot0.current = snapshot

  /** True once the camera has been placed for this board, so later focus changes ease instead of jumping. */
  const placed = useRef(false)
  useEffect(() => {
    // A requested node wins over the overview (the focus effect below places the camera).
    const wanted = focusNodeId && snapshot0.current.nodes.some((n) => n.id === focusNodeId)
    if (!wanted && snapshot0.current.clusters.length) fitBounds(clusterBounds(live.current.graph.clusters), { snap: true, pad: 90 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitBounds])

  useEffect(() => {
    if (!focusNodeId) return
    const n = snapshot0.current.nodes.find((x) => x.id === focusNodeId)
    if (!n) return
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    setSelectedNodeId(n.id)
    focusOn(n.x + NODE_W / 2, n.y + NODE_H / 2, 1, reduceMotion || !placed.current)
    placed.current = true
    bloomRef.current(n.id)
  }, [focusNodeId, focusOn])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 2400)
  }, [])
  const showToastRef = useRef(showToast)
  showToastRef.current = showToast
  useEffect(() => store.onError((m) => showToastRef.current(m)), [store])

  // ---- undo / redo (A0.2): one action = one batch = one step ----
  // Created inside the effect so React StrictMode's mount, cleanup, mount cycle gets a live history
  // (a useMemo'd one would be disposed by the first cleanup and never listen again).
  const historyRef = useRef<ReturnType<typeof createHistory> | null>(null)
  useEffect(() => {
    const h = createHistory(store, { onDropped: (m) => showToastRef.current(m) })
    historyRef.current = h
    return () => {
      h.dispose()
      if (historyRef.current === h) historyRef.current = null
    }
  }, [store])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const key = e.key.toLowerCase()
      const isUndo = key === 'z' && !e.shiftKey
      const isRedo = (key === 'z' && e.shiftKey) || (key === 'y' && e.ctrlKey && !e.metaKey)
      if (!isUndo && !isRedo) return
      // Let text fields keep their own undo; ignore while a drag, the wheel, or the sub-canvas is active.
      if (isTyping() || live.current.sub || live.current.wheel || live.current.look || live.current.dragPos.size) return
      e.preventDefault()
      const h = historyRef.current
      if (h && (isUndo ? h.undo() : h.redo())) showToastRef.current(isUndo ? 'Undone' : 'Redone')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const effectiveStatus = useCallback(
    (n: ViewNode): MasteryStatus => (layer === 'team' ? n.teamStatus ?? 'new' : n.status),
    [layer],
  )

  const bloom = (id: string) => {
    setBloomId(id)
    window.setTimeout(() => setBloomId((b) => (b === id ? null : b)), 450)
  }
  const bloomRef = useRef(bloom)
  bloomRef.current = bloom

  // ---- mastery (private progress; fog of war is derived from it) ----
  const markLearning = useCallback(
    (id: string) => {
      if ((progressStore.get()[id] ?? 'new') === 'new') progressStore.set(id, 'learning')
    },
    [progressStore],
  )

  const setNodeStatus = useCallback(
    (id: string, status: MasteryStatus) => {
      if (layer === 'team') return showToast('The team layer is read-only. Switch to Personal to change your status.')
      progressStore.set(id, status)
    },
    [layer, progressStore, showToast],
  )

  // ---- editing actions (one OpBatch each, so one undo step) ----
  /** Commit ops; on success select/edit the thing that was created. */
  const run = useCallback(
    (ops: Op[], then?: () => void, done?: string) => {
      const r = store.commit(ops)
      if (!r.ok) return showToast(`Couldn't do that: ${r.errors[0]?.message}`)
      then?.()
      if (done) showToast(done)
    },
    [store, showToast],
  )
  const created = useCallback(
    (b: Built | null, kind: 'node' | 'box', edit: boolean) => {
      if (!b) return
      run(b.ops, () => {
        if (kind === 'node') setSelectedNodeId(b.id)
        if (edit) setEditing({ kind, id: b.id })
      })
    },
    [run],
  )
  const menuItems = useCallback(
    (t: CtxTarget): MenuItem[] => {
      const board = store.getSnapshot()
      const g = live.current.graph
      if (t.kind === 'node') {
        const n = g.nodes.find((x) => x.id === t.id)
        if (!n) return []
        const mark = (['learning', 'mastered', 'review'] as const)
          .filter((s) => s !== n.status)
          .map((s): MenuItem => ({ id: `mark-${s}`, label: `Mark as ${STATUS_LABEL[s].toLowerCase()}`, onSelect: () => setNodeStatus(n.id, s) }))
        const items: MenuItem[] = [
          { id: 'look', label: 'Quick Look', shortcut: 'Space', onSelect: () => openLook(n.id) },
          { id: 'open', label: 'Open brief', onSelect: () => openBrief(n.id) },
        ]
        if (canEdit) {
          items.push(
            { id: 'rename', label: 'Edit title', onSelect: () => setEditing({ kind: 'node', id: n.id }) },
            { id: 'connect', label: 'Add connected node', onSelect: () => created(addConnectedNode(board, n.id), 'node', true) },
            { id: 'duplicate', label: 'Duplicate', onSelect: () => created(duplicateNode(board, n.id), 'node', false) },
          )
        }
        mark.forEach((m, i) => items.push(i === 0 ? { ...m, separatorBefore: true } : m))
        if (canEdit) {
          items.push({ id: 'delete', label: 'Delete', danger: true, separatorBefore: true, onSelect: () => run(deleteNode(n.id), () => setSelectedNodeId((s) => (s === n.id ? null : s)), 'Deleted. Press Ctrl+Z to undo.') })
        }
        return items
      }
      if (t.kind === 'box') {
        const box = board.clusters.find((c) => c.id === t.id)
        if (!box) return []
        const items: MenuItem[] = [{ id: 'fit', label: 'Zoom to this box', onSelect: () => fitBounds({ x: box.x, y: box.y, w: box.w, h: box.h }, { pad: 120 }) }]
        if (canEdit) {
          items.push(
            { id: 'new-node', label: 'New node here', onSelect: () => created(newNodeAt(board, t.at.x, t.at.y), 'node', true) },
            { id: 'rename', label: 'Rename box', onSelect: () => setEditing({ kind: 'box', id: box.id }) },
          )
          BOX_THEMES.filter((th) => th !== box.theme).forEach((th, i) =>
            items.push({ id: `color-${th}`, label: `Color: ${th}`, separatorBefore: i === 0, onSelect: () => run(recolorBox(box.id, th)) }),
          )
          items.push(
            { id: 'del-keep', label: 'Delete box, keep nodes', danger: true, separatorBefore: true, onSelect: () => run(deleteBox(box.id, true), undefined, 'Box deleted. Press Ctrl+Z to undo.') },
            { id: 'del-all', label: 'Delete box and its nodes', danger: true, onSelect: () => run(deleteBox(box.id, false), undefined, 'Box and nodes deleted. Press Ctrl+Z to undo.') },
          )
        }
        return items
      }
      const items: MenuItem[] = []
      if (canEdit) {
        items.push(
          { id: 'new-node', label: 'New node here', onSelect: () => created(newNodeAt(board, t.at.x, t.at.y), 'node', true) },
          { id: 'new-box', label: 'New box here', onSelect: () => created(newBoxAt(board, t.at.x, t.at.y), 'box', true) },
        )
      }
      items.push({ id: 'fit-all', label: 'Fit to screen', separatorBefore: items.length > 0, onSelect: () => board.clusters.length && fitBounds(clusterBounds(live.current.graph.clusters), { pad: 90 }) })
      return items
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, canEdit, setNodeStatus, created, run, fitBounds],
  )
  const worldAt = (e: { clientX: number; clientY: number }) => screenToWorld(camera.camRef.current, e.clientX, e.clientY)
  const onNodeMenu = (id: string) => (e: React.MouseEvent) => ctx.onContextMenu({ kind: 'node', id })(e)
  const onBoxMenu = (id: string) => (e: React.MouseEvent) => ctx.onContextMenu({ kind: 'box', id, at: worldAt(e) })(e)

  const openBrief = useCallback(
    (id: string) => {
      setSelectedNodeId(id)
      setBriefNodeId(id)
      markLearning(id)
      bloom(id)
    },
    [markLearning],
  )

  /** Add a node linked from `parentId`, placed to its right, as one batch (node + edge + box growth). */
  const addChildNode = useCallback(
    (parentId: string, content: (parent: ViewNode) => { title: string; type: string; takeaway: string; content: string }, label: string) => {
      const g = live.current.graph
      const parent = g.nodes.find((n) => n.id === parentId)
      if (!parent) return null
      const siblings = g.edges.filter((e) => e.from === parentId).length
      const c = content(parent)
      const child = {
        id: newId(),
        title: c.title,
        x: clamp(parent.x + 265, 40, 2920),
        y: clamp(parent.y - 60 + (siblings % 4) * 120, 40, 2060),
      }
      const ops: Op[] = [
        {
          op: 'add_node', id: child.id, clusterId: parent.clusterId || null, kind: 'concept', title: c.title, x: child.x, y: child.y,
          data: { type: c.type, takeaway: c.takeaway, content: c.content },
        },
        { op: 'add_edge', id: newId(), from: parentId, to: child.id, ...edgeLabelFor(label) },
      ]
      const box = g.clusters.find((cl) => cl.id === parent.clusterId)
      if (box) {
        const grown = fitClusterToNode([box], { ...parent, ...child })[0]
        if (grown.x !== box.x || grown.y !== box.y || grown.w !== box.w || grown.h !== box.h) {
          ops.push({ op: 'update_cluster', id: box.id, patch: { x: grown.x, y: grown.y, w: grown.w, h: grown.h } })
        }
      }
      const r = store.commit(ops)
      if (!r.ok) {
        showToast(`Couldn't add it: ${r.errors[0]?.message}`)
        return null
      }
      progressStore.set(child.id, 'learning')
      return child
    },
    [store, progressStore, showToast],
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
        () => ({ title: item.title, type: 'Material', takeaway: item.desc, content: `${item.badge}. ${item.desc}` }),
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
  const wheelTargetForNode = (n: ViewNode): WheelTarget => {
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
      if (isTyping() || live.current.sub || live.current.wheel || live.current.look) return
      if (e.key === 'Shift' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        openWheelAt(camera.mouseRef.current.x, camera.mouseRef.current.y, 'hold')
      } else if (e.key === 'Escape') {
        setBriefNodeId(null)
        setShowCoverage(false)
        setTool('select')
        setBoxDraft(null)
        boxStart.current = null
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && !document.querySelector('dialog[open]')) {
        const key = e.key.toLowerCase()
        const t = TOOL_BY_KEY.get(key)
        if (t && (canEdit || !t.edit)) setTool(t.id)
        else if (key === 'o' && live.current.selectedNodeId) openBrief(live.current.selectedNodeId)
        else if (e.key === '/' && canEdit) {
          e.preventDefault()
          window.dispatchEvent(new CustomEvent('kanvas:ask-ai'))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openWheelAt, camera.mouseRef, canEdit])

  // ---- guided path (spec 5.1) ----
  const continueLearning = () => {
    const g = graph
    const st = (n: ViewNode) => effectiveStatus(n)
    const prereqsMet = (n: ViewNode) =>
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
    const pct = (nodes: ViewNode[]) =>
      nodes.length ? Math.round((nodes.filter((n) => effectiveStatus(n) === 'mastered').length / nodes.length) * 100) : 0
    // Sticky notes and text labels aren't learning content, so they don't count.
    const counted = graph.nodes.filter((n) => n.kind !== 'note')
    return {
      total: pct(counted),
      perCluster: graph.clusters.map((c) => {
        const nodes = counted.filter((n) => n.clusterId === c.id)
        return { cluster: c, pct: pct(nodes), done: nodes.filter((n) => effectiveStatus(n) === 'mastered').length, count: nodes.length }
      }),
    }
  }, [graph, effectiveStatus])

  /** Reading order for Quick Look's arrows: box by box, then top to bottom, left to right. */
  const lookOrder = useMemo(() => {
    const boxIndex = new Map(graph.clusters.map((c, i) => [c.id, i]))
    return [...graph.nodes]
      .sort((a, b) => (boxIndex.get(a.clusterId) ?? 99) - (boxIndex.get(b.clusterId) ?? 99) || a.y - b.y || a.x - b.x)
      .map((n) => n.id)
  }, [graph.clusters, graph.nodes])
  const connectionsOf = (id: string): Connection[] =>
    graph.edges.flatMap((e): Connection[] => {
      if (e.to === id && nodeById.get(e.from)) return [{ node: nodeById.get(e.from)!, label: e.label, direction: 'in' }]
      if (e.from === id && nodeById.get(e.to)) return [{ node: nodeById.get(e.to)!, label: e.label, direction: 'out' }]
      return []
    })
  /** The node as the current layer sees it (personal or team status). */
  const effectiveNode = (n: ViewNode): ViewNode => ({ ...n, status: effectiveStatus(n) })
  const openLook = useCallback((id: string) => {
    const el = document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`)
    setSelectedNodeId(id)
    setLook({ id, from: el ? el.getBoundingClientRect() : null })
  }, [])
  /** Put keyboard focus back on a node (after in-place editing) so Tab / Enter keep building the map. */
  const focusNodeSoon = (id: string) => window.setTimeout(() => document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`)?.focus(), 40)
  const openLookRef = useRef(openLook)
  openLookRef.current = openLook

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
          className={`viewport tool-${tool} ${camera.dragging ? 'is-grabbing' : ''} ${camera.spacePan ? 'is-space-pan' : ''}`}
          {...camera.handlers}
          onPointerDownCapture={(e) => {
            // Box tool: dragging draws a box instead of panning.
            if (tool !== 'box' || !canEdit || e.button !== 0 || (e.target as HTMLElement).closest('.toolbar')) return
            e.stopPropagation()
            e.currentTarget.setPointerCapture(e.pointerId)
            const w = worldAt(e)
            boxStart.current = w
            setBoxDraft({ x: w.x, y: w.y, w: 0, h: 0 })
          }}
          onPointerMoveCapture={(e) => {
            const s = boxStart.current
            if (!s) return
            e.stopPropagation()
            const w = worldAt(e)
            setBoxDraft({ x: Math.min(s.x, w.x), y: Math.min(s.y, w.y), w: Math.abs(w.x - s.x), h: Math.abs(w.y - s.y) })
          }}
          onPointerUpCapture={(e) => {
            const s = boxStart.current
            if (!s) return
            e.stopPropagation()
            boxStart.current = null
            const d = boxDraft
            setBoxDraft(null)
            setTool('select')
            const big = d && d.w >= 60 && d.h >= 60
            created(big ? newBoxAt(store.getSnapshot(), d.x, d.y, d.w, d.h) : newBoxAt(store.getSnapshot(), s.x, s.y), 'box', true)
          }}
          onContextMenu={(e) => {
            if (live.current.wheel) return e.preventDefault()
            ctx.onContextMenu({ kind: 'canvas', at: worldAt(e) })(e)
          }}
          onClick={(e) => {
            if (camera.wasDragged()) return
            const t = e.target as HTMLElement
            if (t.closest('[data-node-id]') || t.closest('.toolbar')) return
            if (canEdit && PLACE_TOOLS.has(tool)) {
              const at = worldAt(e)
              const board = store.getSnapshot()
              setTool('select')
              created(tool === 'node' ? newNodeAt(board, at.x, at.y) : newNoteAt(board, at.x, at.y, tool === 'text'), 'node', true)
              return
            }
            setSelectedNodeId(null)
          }}
          onDoubleClick={(e) => {
            // Double-click empty canvas (or empty space in a box) to make a node there.
            const t = e.target as HTMLElement
            if (!canEdit || tool !== 'select' || t.closest('[data-node-id]') || t.closest('.cluster-label') || t.closest('.toolbar') || t.closest('input')) return
            const at = worldAt(e)
            created(newNodeAt(store.getSnapshot(), at.x, at.y), 'node', true)
          }}
        >
          <div ref={camera.gridRef} className="grid-layer" />
          <div
            ref={camera.worldRef}
            className={`world ${detailed ? 'is-detailed' : 'is-overview'}`}
            style={{ width: WORLD.w, height: WORLD.h }}
          >
            {boxDraft && <div className="cluster-draft" style={{ left: boxDraft.x, top: boxDraft.y, width: boxDraft.w, height: boxDraft.h }} />}
            {graph.clusters.map((c) => {
              const cov = coverage.perCluster.find((p) => p.cluster.id === c.id)!
              return (
                <div
                  key={c.id}
                  data-cluster-id={c.id}
                  onContextMenu={onBoxMenu(c.id)}
                  className={`cluster ${c.unlocked ? '' : 'is-locked'}`}
                  style={{ left: c.x, top: c.y, width: c.w, height: c.h, '--c': THEME_COLOR[c.theme] } as CSSProperties}
                >
                  <div className="cluster-label">
                    <span className="cluster-dot" />
                    {editing?.kind === 'box' && editing.id === c.id ? (
                      <InlineEdit initial={c.name} label="Box name" onCancel={() => setEditing(null)} onCommit={(v) => {
                        setEditing(null)
                        const name = v.trim()
                        if (name && name !== c.name) run(renameBox(c.id, name))
                      }} />
                    ) : (
                      <span className="cluster-name" onDoubleClick={canEdit ? (e) => { e.stopPropagation(); setEditing({ kind: 'box', id: c.id }) } : undefined}>{c.name}</span>
                    )}
                    <span className="cluster-progress">{cov.done}/{cov.count}</span>
                    {!c.unlocked && <span className="cluster-lock">🔒 Locked</span>}
                  </div>
                </div>
              )
            })}

            <svg className="edges" width={WORLD.w} height={WORLD.h}>
              <defs>
                <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" style={{ fill: 'var(--edge)' }} />
                </marker>
                <marker id="arrow-hi" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" style={{ fill: 'var(--emerald)' }} />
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
                    n.kind === 'note' && (n.type === 'Text' ? 'is-text' : 'is-sticky'),
                    cluster && !cluster.unlocked && 'fog-node',
                    bloomId === n.id && 'node-bloom',
                  ].filter(Boolean).join(' ')}
                  style={{ left: n.x, top: n.y, width: NODE_W, '--status': STATUS_COLOR[status] } as CSSProperties}
                  tabIndex={0}
                  onFocus={() => setSelectedNodeId(n.id)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return
                    const board = store.getSnapshot()
                    if (canEdit && e.key === 'Tab' && !e.shiftKey) {
                      e.preventDefault()
                      created(addConnectedNode(board, n.id), 'node', true) // Tab: connected child
                    } else if (canEdit && e.key === 'Enter') {
                      e.preventDefault()
                      created(addSiblingNode(board, n.id), 'node', true) // Enter: sibling
                    } else if (e.key === 'Enter') openBrief(n.id)
                    else if (canEdit && e.key === 'F2') setEditing({ kind: 'node', id: n.id })
                    else if (canEdit && (e.key === 'Delete' || e.key === 'Backspace')) {
                      e.preventDefault()
                      run(deleteNode(n.id), () => setSelectedNodeId(null), 'Deleted. Press Ctrl+Z to undo.')
                    } else ctx.onKeyDown({ kind: 'node', id: n.id })(e)
                  }}
                  onContextMenu={onNodeMenu(n.id)}
                  onPointerDown={(e) => canEdit && tool === 'select' && camera.startItemDrag(n.id, e)}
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
                    {n.kind !== 'note' && <span className="node-status" title={STATUS_LABEL[status]} />}
                    {n.kind !== 'note' && <span className="node-type">{n.type}</span>}
                    {detailed && n.comments.length > 0 && <span className="node-comments">💬 {n.comments.length}</span>}
                  </div>
                  {editing?.kind === 'node' && editing.id === n.id ? (
                    <InlineEdit initial={n.title} label="Node title" onCancel={() => { setEditing(null); focusNodeSoon(n.id) }} onCommit={(v) => {
                      setEditing(null)
                      focusNodeSoon(n.id)
                      const title = v.trim()
                      if (title && title !== n.title) run(renameNode(n.id, title))
                    }} />
                  ) : (
                    <div className="node-title">{n.title}</div>
                  )}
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

        <Toolbar tool={tool} onTool={setTool} canEdit={canEdit} onAskAi={() => window.dispatchEvent(new CustomEvent('kanvas:ask-ai'))} />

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
              setComments((cs) => ({ ...cs, [briefNode.id]: [...(cs[briefNode.id] ?? []), { author: 'You', text }] }))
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

      {look && (() => {
        const n = nodeById.get(look.id)
        if (!n) return null
        const order = lookOrder
        const i = order.indexOf(n.id)
        const go = (id: string) => openLook(id)
        return (
          <ExpandCard
            key={n.id}
            from={look.from}
            label={n.title}
            onClose={() => setLook(null)}
            returnFocus={() => document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(n.id)}"]`)}
            onPrev={i > 0 ? () => go(order[i - 1]) : undefined}
            onNext={i >= 0 && i < order.length - 1 ? () => go(order[i + 1]) : undefined}
          >
            <QuickLook
              node={effectiveNode(n)}
              boxName={graph.clusters.find((c) => c.id === n.clusterId)?.name}
              connections={connectionsOf(n.id)}
              onJump={go}
              onOpenBrief={() => { setLook(null); openBrief(n.id) }}
            />
          </ExpandCard>
        )
      })()}
      {ctx.menu && <ContextMenu x={ctx.menu.x} y={ctx.menu.y} label={ctx.menu.target.kind === 'node' ? 'Node actions' : ctx.menu.target.kind === 'box' ? 'Box actions' : 'Canvas actions'} items={menuItems(ctx.menu.target)} onClose={ctx.close} />}
      {toast && <div className="toast panel">{toast}</div>}
    </div>
  )
}

interface BoardViewProps {
  boardId: string
  /** A full KanvasApi works; the canvas only uses api.boards. */
  api: BoardApi
  /** Fly to this node and select it once the board has loaded. Unknown ids are ignored. */
  focusNodeId?: string
}

/**
 * The canvas for one board (seam with the app shell: rendered at /board/:id).
 * Loads the board, keeps it in a BoardStore, and saves every edit as an op batch.
 */
export function BoardView({ boardId, api, focusNodeId }: BoardViewProps) {
  const [state, setState] = useState<
    { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; store: BoardStore; progress: ProgressStore; canEdit: boolean }
  >({ status: 'loading' })

  useEffect(() => {
    let cancelled = false
    let store: BoardStore | undefined
    setState({ status: 'loading' })
    loadBoardStore(api, boardId)
      .then(async ({ store: s, progress, projectId }) => {
        store = s
        // Role from the project when the API has one (the standalone demo has none and can edit).
        let canEdit = true
        if (api.projects) {
          try {
            canEdit = can((await api.projects.get(projectId)).role, 'edit')
          } catch {
            canEdit = false
          }
        }
        if (cancelled) return s.dispose()
        setActiveBoardStore(s)
        setState({ status: 'ready', store: s, progress: createProgressStore(api, boardId, progress), canEdit })
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ status: 'error', message: err instanceof Error ? err.message : (err as { message?: string })?.message ?? 'Could not load the board' })
      })
    return () => {
      cancelled = true
      if (store) {
        setActiveBoardStore(null)
        store.dispose()
      }
    }
  }, [api, boardId])

  if (state.status === 'loading') return <div className="board-status">Loading board…</div>
  if (state.status === 'error') return <div className="board-status">Couldn't open this board: {state.message}</div>
  return (
    <BoardCanvas
      key={boardId}
      store={state.store}
      progressStore={state.progress}
      canEdit={state.canEdit}
      team={boardId === DEMO_BOARD_ID ? demoTeamProgress : {}}
      initialComments={boardId === DEMO_BOARD_ID ? demoComments : {}}
      focusNodeId={focusNodeId}
    />
  )
}

export const DEMO_BOARD_ID = 'demo'

let demoApi: BoardApi | undefined
/** In-memory demo board, used when the canvas runs without the app shell. */
export function getDemoBoardApi(): BoardApi {
  return (demoApi ??= createLocalBoardApi({ [DEMO_BOARD_ID]: { snapshot: demoBoard, progress: demoProgress } }))
}

/** Standalone canvas on the demo board (what main.tsx renders until the app shell swaps in BoardView). */
export default function App() {
  return <BoardView boardId={DEMO_BOARD_ID} api={getDemoBoardApi()} />
}
