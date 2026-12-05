import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import knotIcon from './assets/knot-icon.svg'
import { screenToWorld, SEMANTIC_ZOOM_THRESHOLD } from './camera'
import { nodeAtPoint } from './canvas/hitTest'
import { isTyping, useCanvasCamera, type Bounds } from './useCanvasCamera'
import RadialWheel, { type WheelTarget } from './RadialWheel'
import SubCanvas, { layoutItems } from './SubCanvas'
import NodeBrief, { type Connection, type SpawnKind } from './NodeBrief'
import ZoomControls from './ZoomControls'
import { buildSubItems, demoComments, demoProgress, demoTeamProgress, WORLD } from './data'
import { demoBoard } from './shared/fixtures/demoBoard'
import { LIMITS, type Op, type OpBatch } from './shared/ops'
import type { EdgeLabel, MasteryStatus as SharedMastery, SourceRef, TaskStatus } from './shared/types'
import { loadBoardStore, type BoardApi, type BoardStore } from './store/boardStore'
import { useLiveBoard } from './store/useLiveBoard'
import { createMockRealtime } from './store/mockRealtime'
import { onlineList, cursorPeers } from './canvas/presence'
import { OnlineAvatars } from './canvas/OnlineAvatars'
import { CursorLayer, type PeerCursor } from './canvas/CursorLayer'
import { createProgressStore, type ProgressStore } from './store/progressStore'
import { createLocalBoardApi } from './store/localBoardApi'
import { setActiveBoardStore, useBoardSnapshot, useProgress } from './store/activeBoard'
import { toViewGraph } from './store/view'
import { edgeGeometry } from './canvas/geometry'
import { createHistory } from './store/history'
import { ContextMenu, useContextMenu, type MenuItem } from './ui/ContextMenu'
import { can } from './settings/permissions'
import { resolveOverlaps } from './canvas/overlap'
import { ShareDialog } from './settings/ShareDialog'
import type { Project } from './shared/api'
import { useSections } from './canvas/useSections'
import { SectionSidebar } from './canvas/SectionSidebar'
import { normalizeRect, isDrawnSection, sectionBounds, type Section } from './canvas/sections'
import { clampBoxMove, isBoxDragId, shiftChildren, boxDragId, clusterIdOf } from './canvas/boxDrag'
import { InlineEdit } from './canvas/InlineEdit'
import { QuickLook } from './canvas/QuickLook'
import { DocWindow } from './canvas/DocWindow'
import { AiExplainWindow, type ExplainTurn } from './canvas/AiExplainWindow'
import { SourcesPopup } from './canvas/SourcesPopup'
import { boxSources } from './canvas/boxSources'
import { blockedTaskIds, blockersOf } from './canvas/blocked'
import { reviewQueue, reviewCounts } from './canvas/reviewQueue'
import { CANVAS_FILTERS, matchingNodeIds, type CanvasFilterId } from './canvas/filters'
import { clampNodeSize, resizeFromCorner } from './canvas/nodeResize'
import { BoardKanban } from './canvas/BoardKanban'
import { BoardList } from './canvas/BoardList'
import { BoardTimeline } from './canvas/BoardTimeline'
import { groupKanban, listRows, sortRows, type ListSortKey, type SortDir } from './canvas/boardViews'
import { ProposalLayer } from './canvas/ProposalLayer'
import { canSplitByBox, ghostBounds, opsForBoxes, previewProposal, translateProposal } from './canvas/proposal'
import type { AiJobOutcome, FriendAction } from './shared/ai'
import { Toolbar } from './canvas/Toolbar'
import { Minimap } from './canvas/Minimap'
import { CommandPalette, type Command } from './canvas/CommandPalette'
import { PLACE_TOOLS, TOOL_BY_KEY, type Tool } from './canvas/tools'
import { ExpandCard } from './ui/ExpandCard'
import type { Rect } from './ui/expandMath'
import {
  addConnectedNode, addSiblingNode, branchOut, connectNodes, copyNodes, groupIntoBox, LINK_LABELS, newNoteAt, nodesInRect, pasteNodes, snapPosition, deleteNodes, BOX_THEMES, deleteBox, type Clipboard, deleteNode, newBoxAt, newNodeAt, newMediaNodeAt, recolorBox, renameBox, renameNode,
  type Built,
} from './canvas/boardActions'
import { selectAllAction } from './canvas/selectAll'
import { MEDIA_KINDS, mediaKindOf, mediaMeta, placeholderPageUrl } from './canvas/mediaNode'
import { useNodeImages } from './canvas/useNodeImages'
import { recordsByNode } from './canvas/commentSync'
import { fileToDataUrl, IMAGE_ACCEPT, IMAGE_MIME, isImageUrl, withinLimit } from './canvas/nodeImages'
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

/** Last copied selection. Module-level so it survives switching boards (paste across boards). */
let clipboard: Clipboard | null = null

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
  /** The AI endpoints, when the API has them (node brief shortcuts). */
  ai?: BoardApi['ai']
  /** The file API, so node sources can open their file. */
  files?: BoardApi['files']
  /** The live channel (K6), when available; absent on the mock API uses the in-memory fallback. */
  realtime?: import('./shared/realtime').RealtimeApi
  /** The viewer's own presence identity (U20-A). */
  me: import('./shared/realtime').PresenceSelf
  /** The project this board belongs to (for the Share dialog). Absent on the standalone demo. */
  project?: Project
  /** Sharing endpoints (members, invites). When present with a project, the canvas shows a Share button. */
  sharing?: import('./shared/api').KanvasApi['sharing']
  /** Server-backed node comments (K7, #141). Absent on the mock API, which keeps comments in local state only. */
  comments?: import('./shared/api').KanvasApi['comments']
  /** An AI proposal to show as ghost cards. Nothing is added until the user accepts. */
  proposal?: { jobId: string; batch: OpBatch; accept?: boolean }
  /** Called once the user has decided on the proposal. */
  onProposalResolved?: (jobId: string, outcome: AiJobOutcome) => void
  /** Fly to this node and select it (global search opens /board/:id?node=ID). Unknown ids are ignored. */
  focusNodeId?: string
}

type CtxTarget =
  | { kind: 'node'; id: string }
  | { kind: 'box'; id: string; at: { x: number; y: number } }
  | { kind: 'canvas'; at: { x: number; y: number } }

/**
 * U25-A/U20-A: an in-memory live channel for the demo/offline path, used when
 * the API has no real `realtime` (the mock API). Tab-local.
 */
const fallbackRealtime = createMockRealtime(true)

function BoardCanvas({ store, progressStore, team, initialComments, canEdit, focusNodeId, proposal: shellProposal, onProposalResolved: shellResolved, ai, files, realtime, me, project, sharing, comments: commentsApi }: CanvasProps) {
  const snapshot = useBoardSnapshot(store)
  // Apply teammates' saved edits live (U25-A) + presence & cursors (U20-A).
  const liveBoard = useLiveBoard(store, realtime ?? fallbackRealtime, me)
  const onlineMembers = useMemo(() => onlineList(liveBoard.presence, me.userId), [liveBoard.presence, me.userId])
  const peerCursors = useMemo<PeerCursor[]>(
    () => cursorPeers(liveBoard.presence, me.userId).map((member) => ({ member, target: liveBoard.cursors[member.userId] ?? null })),
    [liveBoard.presence, liveBoard.cursors, me.userId],
  )
  const progress = useProgress(progressStore)
  const [comments, setComments] = useState(initialComments)
  // A2.3: when the API has server-backed comments (K7, #141), load the board's
  // comments on open so they survive reloads and show other people's threads.
  // The mock/demo API has no `comments`; the local state above is the fallback.
  useEffect(() => {
    if (!commentsApi) return
    let live = true
    void commentsApi
      .list(store.boardId)
      .then((records) => {
        if (live) setComments(recordsByNode(records))
      })
      .catch(() => {
        /* keep whatever is in local state if the fetch fails */
      })
    return () => {
      live = false
    }
  }, [commentsApi, store.boardId])
  // A2.3: add / reply / resolve persist through the server when it has the
  // comments API, re-reading the board's list so every client converges;
  // otherwise they fall back to a local optimistic update (mock/demo path).
  const reloadComments = useCallback(() => {
    if (!commentsApi) return
    void commentsApi
      .list(store.boardId)
      .then((records) => setComments(recordsByNode(records)))
      .catch(() => {})
  }, [commentsApi, store.boardId])
  const addComment = useCallback(
    (nodeId: string, text: string, parentId?: string) => {
      if (commentsApi) {
        void commentsApi.add(store.boardId, { nodeId, text, parentId }).then(reloadComments).catch(() => {})
        return
      }
      setComments((cs) => ({
        ...cs,
        [nodeId]: [...(cs[nodeId] ?? []), { id: crypto.randomUUID(), author: 'You', text, parentId, timestamp: new Date().toISOString() }],
      }))
    },
    [commentsApi, store.boardId, reloadComments],
  )
  const resolveComment = useCallback(
    (nodeId: string, id: string) => {
      if (commentsApi) {
        void commentsApi.resolve(id, true).then(reloadComments).catch(() => {})
        return
      }
      setComments((cs) => ({ ...cs, [nodeId]: (cs[nodeId] ?? []).map((c) => (c.id === id ? { ...c, resolved: true } : c)) }))
    },
    [commentsApi, reloadComments],
  )
  /** The running expand job from a node brief shortcut, so closing the brief or leaving the board can cancel it. */
  const expandCtrl = useRef<AbortController | null>(null)
  const [expanding, setExpanding] = useState(false)
  /** A proposal started from this canvas (a node brief shortcut), reviewed like the shell's. */
  const [ownProposal, setOwnProposal] = useState<{ jobId: string; batch: OpBatch; accept?: boolean } | undefined>()
  const proposal = shellProposal ?? ownProposal
  const onProposalResolved = (jobId: string, outcome: AiJobOutcome) => {
    if (ownProposal?.jobId === jobId) {
      setOwnProposal(undefined)
      void ai?.reportOutcome(jobId, outcome).catch(() => {})
    } else shellResolved?.(jobId, outcome)
  }
  /** The proposal being reviewed: its ops (already placed beside the board), and counts for the outcome. */
  const [pending, setPending] = useState<{ jobId: string; ops: Op[]; proposedNodes: number; acceptedNodes: number } | null>(null)
  const ctx = useContextMenu<CtxTarget>()
  /** The node title or box name being edited in place. */
  const [editing, setEditing] = useState<{ kind: 'node' | 'box'; id: string } | null>(null)
  /** Live positions while a node is dragged. Committed as one move_nodes batch on release. */
  const [dragPos, setDragPos] = useState<ReadonlyMap<string, { x: number; y: number }>>(new Map())
  /** While a box is dragged: its live top-left, so it and its children move together before the commit. */
  const [boxDragPos, setBoxDragPos] = useState<{ id: string; x: number; y: number } | null>(null)
  /** Accumulated raw delta + the box's child node ids, for a box drag. */
  const boxDrag = useRef<{ id: string; x: number; y: number; childIds: string[] } | null>(null)
  const graph = useMemo(() => toViewGraph(snapshot, progress, team, comments, dragPos), [snapshot, progress, team, comments, dragPos])
  // A3.4 (PM7): canvas filters. The active filter marks matching nodes; the rest fade (stay in place).
  const [activeFilter, setActiveFilter] = useState<CanvasFilterId | null>(null)
  const matchingIds = useMemo(() => matchingNodeIds(graph, activeFilter, { meUserId: 'me' }), [graph, activeFilter])
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  /** The box selected for resizing (click a box frame to show its resize handle). */
  const [selectedBoxId, setSelectedBoxId] = useState<string | null>(null)
  const [briefNodeId, setBriefNodeId] = useState<string | null>(null)
  /** The node whose notes are open in the floating Notion/Docs-style document window. */
  const [docNodeId, setDocNodeId] = useState<string | null>(null)
  /** AI explanation pop-up: which node it explains, its thread, and whether a request is in flight. */
  const [explain, setExplain] = useState<{ nodeId: string; turns: ExplainTurn[] } | null>(null)
  const [explainBusy, setExplainBusy] = useState(false)
  const [layer, setLayer] = useState<CollabLayer>('personal')
  const [sub, setSub] = useState<SubCanvasState | null>(null)
  const [wheel, setWheel] = useState<WheelState | null>(null)
  const [bloomId, setBloomId] = useState<string | null>(null)
  const [showCoverage, setShowCoverage] = useState(false)
  // A3.7: the spaced-repetition review queue panel.
  const [showReview, setShowReview] = useState(false)
  // Share / invite friends from inside the canvas (reuses the dashboard ShareDialog).
  const [shareOpen, setShareOpen] = useState(false)
  const canShare = !!(project && sharing)
  // Sections: a sidebar of named regions you can jump to. Invisible boxes, visible only while drawn/hovered.
  const { sections, addSection, renameSection, removeSection } = useSections(store.boardId)
  // Local images users drop/pick into a media node's placeholder (per board, no backend).
  const { images: nodeImages, setNodeImage, clearNodeImage } = useNodeImages(store.boardId)
  /** Hidden file input for "Set image…"; the node it targets. */
  const imageInputRef = useRef<HTMLInputElement>(null)
  const imageTargetId = useRef<string | null>(null)
  const [sectionsCollapsed, setSectionsCollapsed] = useState(true)
  const [drawingSection, setDrawingSection] = useState(false)
  const [sectionDraft, setSectionDraft] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [activeSection, setActiveSection] = useState<string | null>(null)
  // Retractable left toolbar (sleeker canvas). Persisted so it stays how you left it.
  const [toolbarCollapsed, setToolbarCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem('knot.toolbarCollapsed') === '1' } catch { return false }
  })
  const toggleToolbar = useCallback(() => {
    setToolbarCollapsed((v) => {
      const next = !v
      try { localStorage.setItem('knot.toolbarCollapsed', next ? '1' : '0') } catch { /* private mode: ignore */ }
      return next
    })
  }, [])
  // U2: `D` toggles each node's takeaway under its title, even when zoomed out.
  const [showTakeaways, setShowTakeaways] = useState(false)
  // U5: the coverage panel can be dragged. null = its default centred spot.
  const [coveragePos, setCoveragePos] = useState<{ x: number; y: number } | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<number>()

  // Latest state for event listeners registered once.
  const [tool, setTool] = useState<Tool>('select')
  const [paletteOpen, setPaletteOpen] = useState(false)
  /** Guide lines (world x's and y's) shown while a drag snaps to other nodes. */
  const [guides, setGuides] = useState<{ v: number[]; h: number[] }>({ v: [], h: [] })
  /** Raw (unsnapped) drag positions, so snapping doesn't fight a slow drag. */
  const dragRaw = useRef<Map<string, { x: number; y: number }>>(new Map())
  /** The box being drawn with the Box tool (world coordinates). */
  const [boxDraft, setBoxDraft] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  /** A rectangle drag on the canvas: drawing a box, or a Ctrl/Cmd marquee that selects nodes. */
  const rectDrag = useRef<{ kind: 'box' | 'marquee' | 'section'; x: number; y: number } | null>(null)
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  /** All selected node ids when more than one is selected (the primary is `selectedNodeId`). */
  const [multi, setMulti] = useState<string[]>([])
  /** Dragging from a node's edge handle (world coordinates of the pointer). */
  const [linkDrag, setLinkDrag] = useState<{ from: string; x: number; y: number } | null>(null)
  /** Connector tool: the node you clicked first. */
  const [linkSource, setLinkSource] = useState<string | null>(null)
  /** The connection-type picker, open after a link drag or two connector clicks. */
  const [link, setLink] = useState<{ from: string; to: string | null; at: { x: number; y: number }; screen: { x: number; y: number } } | null>(null)
  /** Quick Look: the node shown full size, and the rect it grows from. */
  const [look, setLook] = useState<{ id: string; from: Rect | null } | null>(null)
  /** The right-click → Sources popup (U12): a node's own sources, or a box's combined. */
  const [sourcesView, setSourcesView] = useState<{ title: string; sources: SourceRef[] } | null>(null)

  const selection = multi.length > 1 ? multi : selectedNodeId ? [selectedNodeId] : []
  // A multi-selection only lasts while its primary node is the selected one.
  useEffect(() => {
    setMulti((m) => (m.length > 1 && selectedNodeId && m.includes(selectedNodeId) ? m : m.length ? [] : m))
  }, [selectedNodeId])
  // Closing the brief, opening another one, or leaving the board aborts a running expand job.
  const briefIdForAbort = briefNodeId
  useEffect(
    () => () => {
      expandCtrl.current?.abort()
      expandCtrl.current = null
      setExpanding(false)
    },
    [briefIdForAbort],
  )
  const live = useRef({ graph, sub, wheel, selectedNodeId, briefNodeId, dragPos, look, tool, selection, paletteOpen, drawingSection, boxDragPos })
  live.current = { graph, sub, wheel, selectedNodeId, briefNodeId, dragPos, look, tool, selection, paletteOpen, drawingSection, boxDragPos }

  const camera = useCanvasCamera({
    initial: { x: 40, y: 60, scale: 0.5 },
    enabled: () => !live.current.sub && !live.current.wheel && !live.current.look && !live.current.paletteOpen,
    onSpaceTap: () => {
      const id = live.current.selectedNodeId
      if (id) openLookRef.current(id)
    },
    onItemDrag: (id, dx, dy) => {
      // Box drag: move the box and every node inside it together (Figma-style frame move).
      if (isBoxDragId(id)) {
        const bd = boxDrag.current
        if (!bd) return
        const box = live.current.graph.clusters.find((c) => c.id === bd.id)
        if (!box) return
        const moved = clampBoxMove({ x: bd.x, y: bd.y, w: box.w, h: box.h }, dx, dy, WORLD)
        bd.x = moved.x
        bd.y = moved.y
        setBoxDragPos({ id: bd.id, x: moved.x, y: moved.y })
        // Shift the children by the same amount, live, through the node drag map.
        const bases = bd.childIds.flatMap((cid) => {
          const base = live.current.dragPos.get(cid) ?? live.current.graph.nodes.find((n) => n.id === cid)
          return base ? [{ id: cid, x: base.x, y: base.y }] : []
        })
        setDragPos(shiftChildren(bases, moved.shiftX, moved.shiftY))
        return
      }
      // Accumulate the raw, unsnapped positions in a ref. Snapping reads these, so a slow drag isn't
      // repeatedly pulled back onto the same guide line by its own previous shift.
      const ids = live.current.selection.includes(id) ? live.current.selection : [id]
      const raw = dragRaw.current
      for (const k of ids) {
        const cur = raw.get(k) ?? live.current.graph.nodes.find((n) => n.id === k)
        // Borderless canvas: a node can roam the whole contract coordinate range, not a tight box.
        if (cur) raw.set(k, { x: clamp(cur.x + dx, WORLD.minX, WORLD.maxX - NODE_W), y: clamp(cur.y + dy, WORLD.minY, WORLD.maxY - NODE_H) })
      }
      // Snap the dragged node to other nodes; shift the whole selection by the same amount.
      const movedNode = raw.get(id)
      let sx = 0
      let sy = 0
      let g: { v: number[]; h: number[] } = { v: [], h: [] }
      if (movedNode && ids.length <= 8) {
        const others = live.current.graph.nodes.filter((n) => !ids.includes(n.id))
        const snapped = snapPosition(movedNode, others)
        sx = snapped.x - movedNode.x
        sy = snapped.y - movedNode.y
        g = snapped.guides
      }
      const shown = new Map<string, { x: number; y: number }>()
      for (const k of ids) { const c = raw.get(k)!; shown.set(k, { x: c.x + sx, y: c.y + sy }) }
      setDragPos(shown)
      setGuides(g)
    },
    onItemDragEnd: (id, moved) => {
      // Box drag: commit the box's new position and its children's, as one undo step.
      if (isBoxDragId(id)) {
        const bd = boxDrag.current
        boxDrag.current = null
        const pos = live.current.boxDragPos
        if (moved && bd && pos) {
          const box = snapshot0.current.clusters.find((c) => c.id === clusterIdOf(id))
          const ops: Op[] = []
          if (box && (pos.x !== box.x || pos.y !== box.y)) ops.push({ op: 'update_cluster', id: bd.id, patch: { x: pos.x, y: pos.y } })
          const moves = [...live.current.dragPos].flatMap(([nid, p]) => {
            const node = snapshot0.current.nodes.find((n) => n.id === nid)
            return node && (p.x !== node.x || p.y !== node.y) ? [{ id: nid, x: p.x, y: p.y }] : []
          })
          if (moves.length) ops.push({ op: 'move_nodes', moves })
          if (ops.length) {
            const r = store.commit(ops)
            if (!r.ok) showToastRef.current(`Couldn't move the box: ${r.errors[0]?.message}`)
          }
        }
        setBoxDragPos(null)
        setDragPos(new Map())
        return
      }
      // One move_nodes batch for everything that moved, so the whole drag is one undo step.
      const moves = [...live.current.dragPos].flatMap(([nid, p]) => {
        const node = snapshot0.current.nodes.find((n) => n.id === nid)
        return node && (p.x !== node.x || p.y !== node.y) ? [{ id: nid, x: p.x, y: p.y }] : []
      })
      if (moved && moves.length) {
        // Where every node ends up after this drag, then nudge apart any cards that overlap —
        // the ones the user just moved stay put, the rest give way. One batch = one undo step.
        const movedIds = new Set(moves.map((m) => m.id))
        const after = snapshot0.current.nodes.map((n) => {
          const m = moves.find((x) => x.id === n.id)
          return { id: n.id, x: m?.x ?? n.x, y: m?.y ?? n.y, w: n.w, h: n.h }
        })
        const pushed = resolveOverlaps(after, { fixed: movedIds })
        const allMoves = [
          ...moves,
          ...[...pushed].flatMap(([nid, p]) => (movedIds.has(nid) ? [] : [{ id: nid, x: p.x, y: p.y }])),
        ]
        const r = store.commit([{ op: 'move_nodes', moves: allMoves }])
        if (!r.ok) showToastRef.current(`Couldn't move it: ${r.errors[0]?.message}`)
      }
      setDragPos(new Map())
      setGuides({ v: [], h: [] })
      dragRaw.current = new Map()
    },
  })
  const { focusOn, fitBounds } = camera
  // Fly the camera to a section and briefly highlight it.
  const jumpToSection = useCallback((s: Section) => {
    fitBounds(sectionBounds(s), { pad: 80 })
    setActiveSection(s.id)
    window.setTimeout(() => setActiveSection((a) => (a === s.id ? null : a)), 1600)
  }, [fitBounds])
  const snapshot0 = useRef(snapshot)
  snapshot0.current = snapshot

  // The assistant (U11) shows the selected nodes as chips and asks about them.
  const selectionKey = selection.join('|')
  useEffect(() => {
    const nodes = selection.map((id) => ({ id, title: snapshot0.current.nodes.find((n) => n.id === id)?.title ?? '' }))
    window.dispatchEvent(new CustomEvent('kanvas:selection', { detail: { nodes } }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey])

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
  // A3.7: nodes due for review (personal mastery), review before learning.
  const dueForReview = useMemo(() => reviewQueue(graph.nodes, effectiveStatus), [graph.nodes, effectiveStatus])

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

  // ---- AI proposal (A1.8): shown as ghost cards, added only when accepted ----
  const staged = useMemo(() => (pending ? previewProposal(snapshot, pending.ops) : null), [pending, snapshot])
  const onResolvedRef = useRef(onProposalResolved)
  onResolvedRef.current = onProposalResolved
  useEffect(() => {
    if (!proposal) return
    const board = store.getSnapshot()
    const ops = translateProposal(board, proposal.batch.ops)
    const s = previewProposal(board, ops)
    if (s.error) {
      showToastRef.current(`The AI's proposal doesn't fit this board: ${s.error}`)
      onResolvedRef.current?.(proposal.jobId, { decision: 'rejected', proposedNodes: s.proposedNodes, acceptedNodes: 0 })
      return
    }
    const b = ghostBounds(s.ghosts)
    // Accepted in the assistant's chat (U11): add it now instead of showing ghost cards.
    if (proposal.accept) {
      const r = store.commit(ops, { type: 'ai', id: proposal.jobId })
      if (r.ok) {
        showToastRef.current(`Added ${s.proposedNodes} nodes. Press Ctrl+Z to undo.`)
        onResolvedRef.current?.(proposal.jobId, { decision: 'accepted_all', proposedNodes: s.proposedNodes, acceptedNodes: s.proposedNodes })
        if (b) fitBounds(b, { pad: 160, maxScale: 0.9 })
        return
      }
      showToastRef.current(`Couldn't add it: ${r.errors[0]?.message}. Review it on the board instead.`)
    }
    setPending({ jobId: proposal.jobId, ops, proposedNodes: s.proposedNodes, acceptedNodes: 0 })
    if (b) fitBounds(b, { pad: 160, maxScale: 0.9 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposal?.jobId])
  const resolveProposal = (p: NonNullable<typeof pending>, accepted: number, everything: boolean) => {
    const decision = accepted === 0 ? 'rejected' : everything && accepted >= p.proposedNodes ? 'accepted_all' : 'accepted_partial'
    onResolvedRef.current?.(p.jobId, { decision, proposedNodes: p.proposedNodes, acceptedNodes: accepted })
    setPending(null)
  }
  const countNodes = (ops: readonly Op[]) => ops.filter((o) => o.op === 'add_node').length
  const acceptProposal = (boxId?: string) => {
    if (!pending) return
    const board = store.getSnapshot()
    const subset = boxId ? opsForBoxes(pending.ops, new Set([boxId]), board) : pending.ops
    const r = store.commit(subset, { type: 'ai', id: pending.jobId })
    if (!r.ok) return showToast(`Couldn't add it: ${r.errors[0]?.message}`)
    const accepted = pending.acceptedNodes + countNodes(subset)
    const rest = boxId ? pending.ops.filter((o) => !subset.includes(o)) : []
    showToast(`Added ${countNodes(subset)} nodes. Press Ctrl+Z to undo.`)
    if (rest.some((o) => o.op === 'add_node' || o.op === 'add_cluster')) setPending({ ...pending, ops: rest, acceptedNodes: accepted })
    else resolveProposal(pending, accepted, !boxId)
  }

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
  // Fill a media node's image placeholder from the user's device (local, per board) — no backend.
  const applyImageFile = useCallback(async (nodeId: string, file: File) => {
    if (!IMAGE_MIME.test(file.type)) { showToast('That file is not an image'); return }
    try {
      const url = await fileToDataUrl(file)
      if (!withinLimit(url)) { showToast('Image too large (max ~3 MB). Paste a URL instead for big images.'); return }
      setNodeImage(nodeId, url)
      showToast('Image added')
    } catch {
      showToast('Could not read that image')
    }
  }, [setNodeImage, showToast])
  const pickImageFor = useCallback((nodeId: string) => {
    imageTargetId.current = nodeId
    imageInputRef.current?.click()
  }, [])
  const pasteImageUrlFor = useCallback((nodeId: string) => {
    const url = window.prompt('Paste an image URL (https://… or data:image/…)')?.trim()
    if (!url) return
    if (!isImageUrl(url)) { showToast('That doesn’t look like an image URL'); return }
    // An external URL is small enough to persist on the board; a data: URL stays local.
    if (url.startsWith('data:')) setNodeImage(nodeId, url)
    else run([{ op: 'update_node', id: nodeId, patch: { fields: { url } } }])
    showToast('Image set')
  }, [setNodeImage, run, showToast])
  const pickImageForRef = useRef(pickImageFor)
  pickImageForRef.current = pickImageFor
  const pasteImageUrlForRef = useRef(pasteImageUrlFor)
  pasteImageUrlForRef.current = pasteImageUrlFor
  // openExplain is defined later (it depends on assistantText); call it through a ref from the menu.
  const openExplainRef = useRef<(nodeId: string) => void>(() => {})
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
      if (t.kind === 'node' && live.current.selection.length > 1 && live.current.selection.includes(t.id)) {
        // Several nodes selected: the same actions apply to all of them, each as one batch.
        const ids = live.current.selection
        const items: MenuItem[] = []
        if (canEdit) items.push({ id: 'group', label: `Group ${ids.length} nodes into a box`, shortcut: 'Cmd G', onSelect: () => created(groupIntoBox(board, ids), 'box', true) })
        ;(['learning', 'mastered', 'review'] as const).forEach((s, i) =>
          items.push({ id: `mark-${s}`, label: `Mark ${ids.length} as ${STATUS_LABEL[s].toLowerCase()}`, separatorBefore: i === 0 && items.length > 0, onSelect: () => ids.forEach((id) => setNodeStatus(id, s)) }),
        )
        if (canEdit) {
          items.push({ id: 'delete', label: `Delete ${ids.length} nodes`, danger: true, separatorBefore: true, onSelect: () => run(deleteNodes(ids), () => { setSelectedNodeId(null); setMulti([]) }, `Deleted ${ids.length} nodes. Press Ctrl+Z to undo.`) })
        }
        return items
      }
      if (t.kind === 'node') {
        const n = g.nodes.find((x) => x.id === t.id)
        if (!n) return []
        const mark = (['learning', 'mastered', 'review'] as const)
          .filter((s) => s !== n.status)
          .map((s): MenuItem => ({ id: `mark-${s}`, label: `Mark as ${STATUS_LABEL[s].toLowerCase()}`, onSelect: () => setNodeStatus(n.id, s) }))
        const items: MenuItem[] = [
          { id: 'notes', label: '📝 Open notes', shortcut: 'E', onSelect: () => setDocNodeId(n.id) },
          ...(ai?.assistant ? [{ id: 'explain', label: '✦ Explain with AI', onSelect: () => openExplainRef.current(n.id) } as MenuItem] : []),
          { id: 'look', label: 'Quick Look', shortcut: 'Space', onSelect: () => openLook(n.id) },
          { id: 'open', label: 'Open brief', onSelect: () => openBrief(n.id) },
          { id: 'sources', label: 'Sources', onSelect: () => setSourcesView({ title: `Sources · ${n.title}`, sources: n.sources ?? [] }) },
        ]
        if (canEdit && mediaKindOf(n) === 'image') {
          items.push(
            { id: 'set-image', label: '🖼 Set image…', separatorBefore: true, onSelect: () => pickImageForRef.current(n.id) },
            { id: 'image-url', label: 'Paste image URL…', onSelect: () => pasteImageUrlForRef.current(n.id) },
          )
        }
        if (canEdit) {
          items.push(
            { id: 'rename', label: 'Edit title', onSelect: () => setEditing({ kind: 'node', id: n.id }) },
            { id: 'connect', label: 'Add connected node', onSelect: () => created(addConnectedNode(board, n.id), 'node', true) },
            { id: 'duplicate', label: 'Duplicate', shortcut: 'Cmd D', onSelect: () => duplicateSelection() },
            { id: 'copy', label: 'Copy', shortcut: 'Cmd C', onSelect: () => copySelection() },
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
        const boxSrc = boxSources(g.nodes, box.id)
        const items: MenuItem[] = [
          { id: 'fit', label: 'Zoom to this box', onSelect: () => fitBounds({ x: box.x, y: box.y, w: box.w, h: box.h }, { pad: 120 }) },
          { id: 'sources', label: 'Sources', onSelect: () => setSourcesView({ title: `Sources · ${box.name}`, sources: boxSrc }) },
        ]
        if (canEdit) {
          items.push(
            { id: 'new-node', label: 'New node here', onSelect: () => created(newNodeAt(board, t.at.x, t.at.y), 'node', true) },
            { id: 'rename', label: 'Rename box', onSelect: () => setEditing({ kind: 'box', id: box.id }) },
          )
          MEDIA_KINDS.forEach((m) => {
            const meta = mediaMeta(m)
            items.push({ id: `new-${m}`, label: `${meta.icon} New ${meta.label.toLowerCase()} here`, onSelect: () => created(newMediaNodeAt(board, t.at.x, t.at.y, meta), 'node', true) })
          })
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
        MEDIA_KINDS.forEach((m, i) => {
          const meta = mediaMeta(m)
          items.push({ id: `new-${m}`, label: `${meta.icon} New ${meta.label.toLowerCase()} here`, separatorBefore: i === 0, onSelect: () => created(newMediaNodeAt(board, t.at.x, t.at.y, meta), 'node', true) })
        })
        if (clipboard) items.push({ id: 'paste', label: `Paste ${clipboard.nodes.length} node${clipboard.nodes.length > 1 ? 's' : ''} here`, shortcut: 'Cmd V', onSelect: () => pasteClipboard(t.at) })
      }
      if (canEdit) items.push({ id: 'layout', label: 'Auto-layout board', separatorBefore: items.length > 0, onSelect: () => void autoLayout() })
      if (canEdit) items.push({ id: 'tidy', label: 'Tidy — spread overlapping nodes', onSelect: () => tidyOverlapsRef.current() })
      items.push({ id: 'fit-all', label: 'Fit to screen', shortcut: 'Cmd 0', separatorBefore: items.length > 0, onSelect: () => board.clusters.length && fitBounds(clusterBounds(live.current.graph.clusters), { pad: 90 }) })
      if (canEdit && board.nodes.length) {
        items.push({ id: 'select-all', label: 'Select all nodes', shortcut: 'Cmd A', separatorBefore: true, onSelect: () => { const n = selectAllNodesRef.current(); if (n) showToast(`Selected all ${n} nodes`) } })
        items.push({ id: 'delete-all', label: 'Delete all nodes', shortcut: 'Cmd A, Cmd A', danger: true, onSelect: () => deleteAllNodesRef.current() })
      }
      return items
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, canEdit, setNodeStatus, created, run, fitBounds, showToast, ai],
  )
  const copySelection = useCallback(() => {
    const ids = live.current.selection
    const clip = copyNodes(store.getSnapshot(), ids)
    if (!clip) return
    clipboard = clip
    showToast(`Copied ${clip.nodes.length} node${clip.nodes.length > 1 ? 's' : ''}`)
  }, [store, showToast])

  const pasteClipboard = useCallback(
    (worldAtPoint?: { x: number; y: number }) => {
      if (!clipboard) return
      // From the keyboard: the cursor's world point. From the menu: the right-clicked world point.
      const world = worldAtPoint ?? screenToWorld(camera.camRef.current, camera.mouseRef.current.x, camera.mouseRef.current.y)
      const { ops, ids } = pasteNodes(store.getSnapshot(), clipboard, world.x, world.y)
      const r = store.commit(ops)
      if (!r.ok) return showToast(`Couldn't paste: ${r.errors[0]?.message}`)
      setSelectedNodeId(ids[ids.length - 1])
      setMulti(ids.length > 1 ? ids : [])
      showToast(`Pasted ${ids.length} node${ids.length > 1 ? 's' : ''}. Press Ctrl+Z to undo.`)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, camera, showToast],
  )

  const duplicateSelection = useCallback(() => {
    const clip = copyNodes(store.getSnapshot(), live.current.selection)
    if (!clip) return
    const minX = Math.min(...clip.nodes.map((n) => n.x))
    const minY = Math.min(...clip.nodes.map((n) => n.y))
    const { ops, ids } = pasteNodes(store.getSnapshot(), clip, minX + 40, minY + 40)
    const r = store.commit(ops)
    if (!r.ok) return showToast(`Couldn't duplicate: ${r.errors[0]?.message}`)
    setSelectedNodeId(ids[ids.length - 1])
    setMulti(ids.length > 1 ? ids : [])
    showToast(`Duplicated ${ids.length} node${ids.length > 1 ? 's' : ''}. Press Ctrl+Z to undo.`)
  }, [store, showToast])

  /** Re-lay out every box and node with the shared ELK layout (T9). One batch, so one undo step. */
  const autoLayout = useCallback(async () => {
    const board = store.getSnapshot()
    if (board.nodes.length === 0) return showToast('Nothing to arrange yet')
    const { layoutBoard, layoutOps } = await import('./shared/layout')
    const xs = [...board.clusters.map((c) => c.x), ...board.nodes.map((n) => n.x)]
    const ys = [...board.clusters.map((c) => c.y), ...board.nodes.map((n) => n.y)]
    const layout = await layoutBoard(board, { origin: { x: Math.min(...xs), y: Math.min(...ys) } })
    const ops = layoutOps(board, layout)
    if (ops.length === 0) return showToast('Already tidy')
    run(ops, () => window.setTimeout(() => { if (live.current.graph.clusters.length) fitBounds(clusterBounds(live.current.graph.clusters), { pad: 90 }) }, 80), 'Rearranged. Press Ctrl+Z to undo.')
  }, [store, run, showToast, fitBounds])

  /** Nudge any overlapping node cards apart (one undo step), without a full re-layout. */
  const tidyOverlaps = useCallback(() => {
    const board = store.getSnapshot()
    const pushed = resolveOverlaps(board.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h })))
    if (pushed.size === 0) return showToast('No overlaps — everything is clear')
    const moves = [...pushed].map(([id, p]) => ({ id, x: p.x, y: p.y }))
    run([{ op: 'move_nodes', moves }], undefined, `Spread ${moves.length} overlapping node${moves.length > 1 ? 's' : ''}. Press Ctrl+Z to undo.`)
  }, [store, run, showToast])
  // The context-menu builder (a useMemo above) reads this through a ref so it needn't depend on a later callback.
  const tidyOverlapsRef = useRef(tidyOverlaps)
  tidyOverlapsRef.current = tidyOverlaps

  // Figma/Canva: Cmd/Ctrl+A selects every node. Returns how many were selected.
  const selectAllNodes = useCallback(() => {
    const ids = live.current.graph.nodes.map((n) => n.id)
    if (!ids.length) return 0
    setSelectedNodeId(ids[ids.length - 1])
    setMulti(ids.length > 1 ? ids : [])
    return ids.length
  }, [])

  // Delete every node on the board in one undo step (Cmd/Ctrl+A again, or the palette).
  const deleteAllNodes = useCallback(() => {
    const ids = live.current.graph.nodes.map((n) => n.id)
    if (!ids.length) return showToast('Nothing to delete')
    run(deleteNodes(ids), () => { setSelectedNodeId(null); setMulti([]) }, `Deleted all ${ids.length} nodes. Press Ctrl+Z to undo.`)
  }, [run, showToast])

  // Figma/Canva: Cmd/Ctrl+G groups the selection into a box.
  const groupSelection = useCallback(() => {
    const ids = live.current.selection
    if (ids.length < 1) return showToast('Select nodes first, then Cmd+G to group them')
    created(groupIntoBox(store.getSnapshot(), ids), 'box', true)
  }, [created, store, showToast])
  // The context-menu builder (a useMemo above) reads these through refs so it
  // doesn't depend on callbacks defined later in the component body.
  const selectAllNodesRef = useRef(selectAllNodes)
  selectAllNodesRef.current = selectAllNodes
  const deleteAllNodesRef = useRef(deleteAllNodes)
  deleteAllNodesRef.current = deleteAllNodes


  const worldAt = (e: { clientX: number; clientY: number }) => screenToWorld(camera.camRef.current, e.clientX, e.clientY)
  // U20-A: broadcast my own cursor over the live channel, throttled to <=20/s.
  const lastCursorSent = useRef(0)
  const broadcastCursor = (e: { clientX: number; clientY: number }) => {
    const now = performance.now()
    if (now - lastCursorSent.current < 50) return
    lastCursorSent.current = now
    const w = worldAt(e)
    liveBoard.sendCursor({ x: w.x, y: w.y })
  }
  // U1: drag a node's corner to resize. Writes live size to the DOM during the drag
  // (no per-frame React re-render), then commits one update_node { w, h } on release.
  const startNodeResize = (e: ReactPointerEvent<HTMLSpanElement>, nodeId: string) => {
    e.preventDefault()
    e.stopPropagation()
    const el = (e.currentTarget.closest('[data-node-id]') as HTMLElement) ?? null
    if (!el) return
    const startRect = el.getBoundingClientRect()
    const scale = camera.camRef.current.scale || 1
    const startW = startRect.width / scale
    const startH = startRect.height / scale
    const startX = e.clientX
    const startY = e.clientY
    let size = { w: clampNodeSize(startW), h: clampNodeSize(startH) }
    const move = (ev: PointerEvent) => {
      size = resizeFromCorner(startW, startH, (ev.clientX - startX) / scale, (ev.clientY - startY) / scale)
      el.style.width = `${size.w}px`
      el.style.height = `${size.h}px`
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      store.commit([{ op: 'update_node', id: nodeId, patch: { w: size.w, h: size.h } }])
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  // Drag a box's corner to resize it. Live size to the DOM during the drag, one update_cluster on release.
  const startBoxResize = (e: ReactPointerEvent<HTMLSpanElement>, boxId: string) => {
    e.preventDefault()
    e.stopPropagation()
    const el = (e.currentTarget.closest('[data-cluster-id]') as HTMLElement) ?? null
    if (!el) return
    const scale = camera.camRef.current.scale || 1
    const startRect = el.getBoundingClientRect()
    const startW = startRect.width / scale
    const startH = startRect.height / scale
    const startX = e.clientX
    const startY = e.clientY
    let size = { w: Math.max(120, startW), h: Math.max(100, startH) }
    const move = (ev: PointerEvent) => {
      size = { w: Math.max(120, startW + (ev.clientX - startX) / scale), h: Math.max(100, startH + (ev.clientY - startY) / scale) }
      el.style.width = `${size.w}px`
      el.style.height = `${size.h}px`
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      store.commit([{ op: 'update_cluster', id: boxId, patch: { w: Math.round(size.w), h: Math.round(size.h) } }])
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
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

  // Friend's pointing from the assistant (U11): fly to a node, select what it highlights, or open a brief.
  useEffect(() => {
    const onAction = (e: Event) => {
      const a = (e as CustomEvent<FriendAction>).detail
      // A graded quiz answer (Friend FR9): the progress store shows the mastery on the canvas and saves it.
      if (a.kind === 'set_mastery') return progressStore.set(a.nodeId, a.status)
      const ids = a.kind === 'focus' && 'nodeId' in a.target ? [a.target.nodeId] : a.kind === 'open_brief' ? [a.nodeId] : a.kind === 'highlight' ? a.nodeIds : []
      const n = snapshot0.current.nodes.find((x) => x.id === ids[0])
      if (!n) return
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
      setSelectedNodeId(n.id)
      if (ids.length > 1) setMulti(ids)
      focusOn(n.x + NODE_W / 2, n.y + NODE_H / 2, 1, reduceMotion)
      if (a.kind === 'open_brief') openBrief(n.id)
    }
    window.addEventListener('kanvas:friend-action', onAction)
    return () => window.removeEventListener('kanvas:friend-action', onAction)
  }, [focusOn, openBrief, progressStore])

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

  /** Ask the AI to expand a node (A1.9). The answer comes back as a proposal, reviewed on the canvas. */
  const expandNode = useCallback(
    async (nodeId: string, kind: SpawnKind, selection?: string) => {
      if (!ai) return spawnChild(nodeId, kind, selection)
      if (expandCtrl.current) return // one job at a time (the shortcut buttons are disabled meanwhile)
      const mode = { explain: 'deeper', example: 'example', analogy: 'analogy' }[kind] as 'deeper' | 'example' | 'analogy'
      const ctrl = new AbortController()
      expandCtrl.current = ctrl
      setExpanding(true)
      showToastRef.current('The AI is working on it…')
      const finish = () => {
        if (expandCtrl.current === ctrl) expandCtrl.current = null
        setExpanding(false)
      }
      try {
        let jobId: string | undefined
        let batch: OpBatch | null = null
        let failure: string | undefined
        for await (const ev of ai.run({ kind: 'expand_node', boardId: store.boardId, baseVersion: store.getVersion(), nodeId, mode, ...(selection?.trim() ? { selection: selection.trim().slice(0, LIMITS.maxContentLength) } : {}) }, ctrl.signal)) {
          if (ev.type === 'job') jobId = ev.jobId
          else if (ev.type === 'done') batch = ev.batch
          else if (ev.type === 'error') failure = ev.message
        }
        // The brief was closed (or the board left) while it ran: drop the answer instead of opening a proposal nobody asked for.
        if (ctrl.signal.aborted) return
        finish()
        if (batch && jobId) {
          setBriefNodeId(null)
          setOwnProposal({ jobId, batch })
        } else showToastRef.current(failure ?? 'The AI had nothing to add.')
      } catch (err) {
        if (ctrl.signal.aborted) return
        finish()
        showToastRef.current((err as { message?: string })?.message ?? 'The AI could not be reached.')
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ai, store],
  )
  /**
   * Ask the assistant for plain text (U11 chat channel): send a message, collect the streamed
   * reply. Used by the note window's Ask-AI and "brief into takeaway". Returns the text, or null.
   */
  const assistantText = useCallback(
    async (message: string): Promise<string | null> => {
      if (!ai?.assistant) return null
      let text = ''
      for await (const ev of ai.assistant({ boardId: store.boardId, baseVersion: store.getVersion(), message, conversationId: null })) {
        if (ev.type === 'message_delta') text += ev.text
        else if (ev.type === 'error') throw new Error(ev.message)
      }
      return text.trim() || null
    },
    [ai, store],
  )
  /**
   * Build a compact context brief for a node: its own title/type/notes plus its
   * direct neighbours (via edges) and the box it sits in. Used to ground the AI
   * explanation so it talks about THIS node, not a generic topic.
   */
  const nodeContext = useCallback((nodeId: string): string => {
    const g = live.current.graph
    const node = g.nodes.find((n) => n.id === nodeId)
    if (!node) return ''
    const box = g.clusters.find((c) => c.id === node.clusterId)
    const neighbours = g.edges
      .filter((e) => e.from === nodeId || e.to === nodeId)
      .map((e) => {
        const otherId = e.from === nodeId ? e.to : e.from
        const other = g.nodes.find((n) => n.id === otherId)
        if (!other) return null
        const dir = e.from === nodeId ? `${e.label} →` : `← ${e.label}`
        return `  • ${dir} ${other.title} (${other.type})`
      })
      .filter(Boolean)
      .slice(0, 12)
    const lines = [
      `Node: ${node.title}`,
      `Type: ${node.type}`,
      node.takeaway ? `Key takeaway: ${node.takeaway}` : null,
      node.content ? `Notes:\n${node.content}` : null,
      box ? `Inside box: ${box.name ?? '(untitled)'}` : null,
      neighbours.length ? `Connected to:\n${neighbours.join('\n')}` : null,
    ].filter(Boolean)
    return lines.join('\n')
  }, [])

  /**
   * Ask the assistant to explain a node (or answer a follow-up about it) and show
   * the answer in the floating AI pop-up — this NEVER edits the node's notes. The
   * first question when opening is an auto "explain this node more deeply".
   */
  const askExplain = useCallback(
    async (nodeId: string, question: string) => {
      if (!ai?.assistant) { showToast('Connect a model to use Ask AI'); return }
      // Append the pending turn immediately so the pop-up shows the question + a spinner.
      setExplain((cur) => {
        const turns = cur && cur.nodeId === nodeId ? cur.turns : []
        return { nodeId, turns: [...turns, { question, answer: null }] }
      })
      setExplainBusy(true)
      const ctx = nodeContext(nodeId)
      const prompt =
        `You are a tutor explaining one node on a learning map. Use the context to ground your answer in THIS node.\n\n` +
        `${ctx}\n\n` +
        `Request: ${question}\n\n` +
        `Answer in clear Markdown (short paragraphs, bullets where useful). Explain it deeply but plainly. Do not repeat the context verbatim.`
      try {
        const answer = await assistantText(prompt)
        setExplain((cur) => {
          if (!cur || cur.nodeId !== nodeId) return cur
          const turns = cur.turns.slice()
          const last = turns.length - 1
          turns[last] = { ...turns[last], answer: answer ?? null, error: answer ? undefined : 'The AI had nothing to add.' }
          return { ...cur, turns }
        })
      } catch (e) {
        const msg = (e as { message?: string })?.message ?? 'The AI could not be reached.'
        setExplain((cur) => {
          if (!cur || cur.nodeId !== nodeId) return cur
          const turns = cur.turns.slice()
          const last = turns.length - 1
          turns[last] = { ...turns[last], answer: null, error: msg }
          return { ...cur, turns }
        })
      } finally {
        setExplainBusy(false)
      }
    },
    [ai, assistantText, nodeContext, showToast],
  )

  /** Open the explanation pop-up for a node and kick off the first deep explanation. */
  const openExplain = useCallback(
    (nodeId: string) => {
      setExplain({ nodeId, turns: [] })
      void askExplain(nodeId, 'Explain this node more deeply.')
    },
    [askExplain],
  )
  openExplainRef.current = openExplain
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
  /**
   * Slide cards from the real uploaded file (#186): the pages each node cites (`sources`), or the whole file for a
   * single node that cites no page. Resolves null when no node has a file or the server can't draw its pages, so
   * the synthesized cards stay.
   */
  const realSlideItems = useCallback(
    async (nodes: ViewNode[], wholeFileForOne: boolean): Promise<SubCanvasItem[] | null> => {
      if (!files?.pages) return null
      const refs = nodes.map((n) => {
        const cited = (n.sources ?? []).filter((r) => (r.kind ?? 'file') === 'file' && r.fileId)
        const fileId = cited[0]?.fileId ?? n.fields?.fileId
        const pages = cited.filter((r) => r.fileId === fileId && r.page).map((r) => r.page as number)
        return { node: n, fileId, pages: [...new Set(pages)].sort((a, b) => a - b) }
      }).filter((r): r is typeof r & { fileId: string } => Boolean(r.fileId))
      if (refs.length === 0) return null
      const byFile = new Map<string, Promise<{ pages: Awaited<ReturnType<NonNullable<typeof files.pages>>>; name?: string }>>()
      for (const { fileId } of refs) {
        if (!byFile.has(fileId)) {
          byFile.set(fileId, Promise.all([files.pages(fileId), files.get(fileId).then((f) => f.name).catch(() => undefined)]).then(([pages, name]) => ({ pages, name })))
        }
      }
      const items: SubCanvasItem[] = []
      for (const { node, fileId, pages } of refs) {
        const { pages: drawn, name } = await byFile.get(fileId)!
        if (drawn.length === 0) continue
        const wanted = pages.length > 0 ? drawn.filter((p) => pages.includes(p.page)) : wholeFileForOne ? drawn : drawn.slice(0, 1)
        const quotes = new Map((node.sources ?? []).filter((r) => r.fileId === fileId && r.page && r.quote).map((r) => [r.page as number, r.quote as string]))
        wanted.forEach((p) => {
          const third = Math.min(2, Math.floor((items.length * 3) / Math.max(1, drawn.length)))
          items.push({
            id: `${node.id}-page-${fileId}-${p.page}`,
            order: items.length,
            stage: (['Input', 'Core Concept', 'Output'] as const)[third],
            badge: `Page ${p.page}${name ? ` • ${name}` : ''}`,
            title: `${node.title} · page ${p.page}`,
            desc: quotes.get(p.page) ?? node.takeaway,
            accent: BOX_THEMES[items.length % BOX_THEMES.length],
            x: 0,
            y: 0,
            sourceNodeId: node.id,
            sourceTitle: node.title,
            ...(name ? { fileName: name } : {}),
            page: p.page,
            imageUrl: p.imageUrl,
            aspect: p.width / p.height,
          })
        })
      }
      return items.length > 0 ? items : null
    },
    [files],
  )

  const openMaterial = useCallback(
    (target: WheelTarget, kind: MaterialKind) => {
      const g = live.current.graph
      const nodes = target.scope === 'node' ? g.nodes.filter((n) => n.id === target.id) : g.nodes.filter((n) => n.clusterId === target.id)
      if (target.scope === 'node') {
        const node = nodes[0]
        if (!node) return
        setSub({
          nodeId: node.id, scope: 'node', title: node.title, kind, sortMode: 'sequence',
          items: layoutItems(buildSubItems(node, kind), 'sequence'),
        })
      } else {
        if (nodes.length === 0) return showToast('This box has no nodes yet')
        const items = nodes.flatMap((n) => buildSubItems(n, kind)).map((it, i) => ({ ...it, order: i }))
        setSub({
          nodeId: target.id, scope: 'container', title: `${target.label} · all ${nodes.length} nodes`, kind,
          sortMode: 'sequence', items: layoutItems(items, 'sequence'),
        })
      }
      // Slides and diagrams: swap the synthesized cards for the uploaded file's real pages once the server has drawn them.
      if (kind === 'notes') return
      const hasFile = nodes.some((n) => (n.sources ?? []).some((r) => r.fileId) || n.fields?.fileId)
      if (hasFile && files?.pages) showToast('Loading the real pages… the first time can take up to a minute')
      realSlideItems(nodes, target.scope === 'node')
        .then((real) => {
          if (!real) return
          setSub((cur) => (cur && cur.nodeId === target.id && cur.kind === kind ? { ...cur, items: layoutItems(real, 'sequence') } : cur))
        })
        .catch(() => showToast("Couldn't load the slide images; showing text cards"))
    },
    [showToast, realSlideItems, files],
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
    // A loose node (no box) or a stale clusterId must not crash the wheel — fall back to the node's own theme.
    const c = live.current.graph.clusters.find((cl) => cl.id === n.clusterId)
    return { scope: 'node', id: n.id, label: n.title, sublabel: n.type, theme: c?.theme ?? 'indigo' }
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
      // A box drawn over the nodes (e.g. after "group all into a box") can steal the DOM hit, so
      // fall back to geometry: the topmost node whose card actually contains this point wins.
      const world = screenToWorld(camera.camRef.current, x, y)
      const geomNodeId = nodeId ?? nodeAtPoint(g.nodes, world.x, world.y)
      const node = geomNodeId ? g.nodes.find((n) => n.id === geomNodeId) : undefined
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
        setSelectedBoxId(null)
        setSectionDraft(null)
        setDrawingSection(false)
        setSelectedBoxId(null)
        setMarquee(null)
        rectDrag.current = null
        setLinkSource(null)
        setLink(null)
        setMulti([])
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && !document.querySelector('dialog[open]')) {
        const key = e.key.toLowerCase()
        if (key === 'd') { setShowTakeaways((v) => !v); return }
        if (key === 'e' && live.current.selectedNodeId) { setDocNodeId(live.current.selectedNodeId); return }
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

  // U5: drag the coverage panel by its header. Pointer-based, clamped to the viewport.
  const startCoverageDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.coverage-close')) return
    const panel = e.currentTarget.closest('.coverage-pop') as HTMLElement | null
    if (!panel) return
    const rect = panel.getBoundingClientRect()
    const offsetX = e.clientX - rect.left
    const offsetY = e.clientY - rect.top
    const move = (ev: PointerEvent) => {
      const x = clamp(ev.clientX - offsetX, 8, window.innerWidth - rect.width - 8)
      const y = clamp(ev.clientY - offsetY, 8, window.innerHeight - rect.height - 8)
      setCoveragePos({ x, y })
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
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

  const blockedIds = useMemo(() => blockedTaskIds(graph), [graph])

  const [boardView, setBoardView] = useState<'canvas' | 'board' | 'list' | 'timeline'>('canvas')
  const [timelineMode, setTimelineMode] = useState<'student' | 'project'>('project')
  const [listSort, setListSort] = useState<{ key: ListSortKey; dir: SortDir }>({ key: 'title', dir: 'asc' })
  const kanbanColumns = useMemo(() => groupKanban(graph), [graph])
  const listViewRows = useMemo(() => sortRows(listRows(graph, blockedIds), listSort.key, listSort.dir), [graph, blockedIds, listSort])
  const onSetTaskStatus = useCallback(
    (id: string, status: TaskStatus) => run([{ op: 'update_node', id, patch: { fields: { taskStatus: status } } }]),
    [run],
  )
  const onSortList = useCallback(
    (key: ListSortKey) => setListSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' })),
    [],
  )

  // Cmd/Ctrl+K opens the command palette from anywhere on the board.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      // Cmd/Ctrl+K or Cmd/Ctrl+F opens the Spotlight search from anywhere except a sub-canvas, even from a text field.
      if (mod && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'f') && !live.current.sub) {
        e.preventDefault()
        setPaletteOpen(true)
        return
      }
      if (isTyping() || live.current.sub || live.current.wheel || live.current.look || live.current.paletteOpen) return
      const hasTextSelection = !(window.getSelection()?.isCollapsed ?? true)
      if (mod && e.key.toLowerCase() === 'a' && !e.shiftKey && !hasTextSelection) {
        // Figma/Canva: select everything. Press again, with all already selected, to delete all.
        e.preventDefault()
        const action = selectAllAction({ allIds: live.current.graph.nodes.map((n) => n.id), selected: live.current.selection, canEdit })
        if (action === 'delete-all') deleteAllNodes()
        else if (action === 'select-all') {
          const n = selectAllNodes()
          if (n) showToastRef.current(canEdit ? `Selected all ${n} nodes · Cmd+A again to delete, or press Delete` : `Selected all ${n} nodes`)
        }
      } else if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        camera.zoomBy(1.25)
      } else if (mod && e.key === '-') {
        e.preventDefault()
        camera.zoomBy(0.8)
      } else if (mod && e.key === '0') {
        // Cmd/Ctrl+0: fit the board to the screen (Figma's zoom-to-fit).
        e.preventDefault()
        if (live.current.graph.clusters.length) fitBounds(clusterBounds(live.current.graph.clusters), { pad: 90 })
      } else if (mod && e.key.toLowerCase() === 'g' && canEdit && !e.shiftKey) {
        e.preventDefault()
        groupSelection()
      } else if (mod && e.key.toLowerCase() === 'c' && live.current.selection.length && !hasTextSelection) {
        e.preventDefault()
        copySelection()
      } else if (mod && e.key.toLowerCase() === 'v' && clipboard && canEdit) {
        e.preventDefault()
        pasteClipboard()
      } else if (mod && e.key.toLowerCase() === 'd' && live.current.selection.length && canEdit) {
        e.preventDefault()
        duplicateSelection()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copySelection, pasteClipboard, duplicateSelection, selectAllNodes, deleteAllNodes, groupSelection, camera, fitBounds, canEdit])
  const buildCommands = (): Command[] => {
    const act = (id: string, label: string, run: () => void, hint?: string): Command => ({ id, label, group: 'Action', hint, run })
    const sel = live.current.selectedNodeId
    const list: Command[] = [
      act('tool-select', 'Tool: Select', () => setTool('select'), 'V'),
      act('tool-hand', 'Tool: Hand (pan)', () => setTool('hand'), 'H'),
      ...(canEdit
        ? [
            act('tool-box', 'Tool: Box', () => setTool('box'), 'B'),
            act('tool-node', 'Tool: Node', () => setTool('node'), 'N'),
            act('tool-sticky', 'Tool: Sticky note', () => setTool('sticky'), 'S'),
            act('tool-text', 'Tool: Text label', () => setTool('text'), 'T'),
            act('tool-connect', 'Tool: Connector', () => setTool('connect'), 'C'),
            act('layout', 'Auto-layout board', () => void autoLayout()),
            act('tidy', 'Tidy — spread overlapping nodes', () => tidyOverlaps()),
            act('ask-ai', 'Ask AI', () => window.dispatchEvent(new CustomEvent('kanvas:ask-ai')), '/'),
          ]
        : []),
      act('undo', 'Undo', () => historyRef.current?.undo(), 'Ctrl+Z'),
      act('redo', 'Redo', () => historyRef.current?.redo(), 'Shift+Ctrl+Z'),
      act('fit', 'Fit to screen', () => graph.clusters.length && fitBounds(clusterBounds(graph.clusters), { pad: 90 })),
      act('toggle-toolbar', toolbarCollapsed ? 'Show the toolbar' : 'Hide the toolbar', () => toggleToolbar()),
      act('zoom-in', 'Zoom in', () => camera.zoomBy(1.25)),
      act('zoom-out', 'Zoom out', () => camera.zoomBy(0.8)),
      act('continue', 'Continue learning', continueLearning),
      act('layer', layer === 'personal' ? 'Show the team layer' : 'Show my personal layer', () => setLayer((l) => (l === 'personal' ? 'team' : 'personal'))),
      ...(sel ? [act('notes', 'Open notes (document window)', () => setDocNodeId(sel), 'E'), act('look', 'Quick Look the selected node', () => openLook(sel), 'Space'), act('brief', 'Open the selected node\'s brief', () => openBrief(sel), 'O')] : []),
      ...(sel && canEdit ? [act('delete', 'Delete the selected node', () => run(deleteNode(sel), () => setSelectedNodeId(null), 'Deleted. Press Ctrl+Z to undo.'), 'Del')] : []),
      ...(sel ? [act('copy', 'Copy selection', () => copySelection(), 'Cmd C')] : []),
      ...(sel && canEdit ? [act('duplicate', 'Duplicate selection', () => duplicateSelection(), 'Cmd D')] : []),
      ...(clipboard && canEdit ? [act('paste', 'Paste', () => pasteClipboard(), 'Cmd V')] : []),
      ...(canEdit && graph.nodes.length ? [act('select-all', 'Select all nodes', () => { const n = selectAllNodes(); if (n) showToast(`Selected all ${n} nodes`) }, 'Cmd A')] : []),
      ...(canEdit && graph.nodes.length ? [act('group', 'Group selection into a box', () => groupSelection(), 'Cmd G')] : []),
      ...(canEdit && graph.nodes.length ? [act('delete-all', 'Delete all nodes', () => deleteAllNodes(), 'Cmd A, Cmd A')] : []),
    ]
    for (const c of graph.clusters) list.push({ id: `box-${c.id}`, label: `Zoom to box: ${c.name}`, group: 'Box', run: () => fitBounds({ x: c.x, y: c.y, w: c.w, h: c.h }, { pad: 120 }) })
    for (const n of graph.nodes) {
      const box = graph.clusters.find((c) => c.id === n.clusterId)?.name
      list.push({ id: `node-${n.id}`, label: `Go to: ${n.title}`, group: 'Node', hint: box ?? 'Node', run: () => { setSelectedNodeId(n.id); focusOn(n.x + NODE_W / 2, n.y + NODE_H / 2, 1); bloom(n.id) } })
    }
    return list
  }

  /** Reading order for Quick Look's arrows: box by box, then top to bottom, left to right. */
  const lookOrder = useMemo(() => {
    const boxIndex = new Map(graph.clusters.map((c, i) => [c.id, i]))
    return [...graph.nodes]
      .sort((a, b) => (boxIndex.get(a.clusterId) ?? 99) - (boxIndex.get(b.clusterId) ?? 99) || a.y - b.y || a.x - b.x)
      .map((n) => n.id)
  }, [graph.clusters, graph.nodes])
  /** Display label for a connection, making `blocks` read as a dependency with a clear direction. */
  const connLabel = (label: string, direction: 'in' | 'out') =>
    label === 'blocks' ? (direction === 'out' ? 'blocks' : 'blocked by') : label
  const connectionsOf = (id: string): Connection[] =>
    graph.edges.flatMap((e): Connection[] => {
      if (e.to === id && nodeById.get(e.from)) return [{ node: nodeById.get(e.from)!, label: connLabel(e.label, 'in'), direction: 'in' }]
      if (e.from === id && nodeById.get(e.to)) return [{ node: nodeById.get(e.to)!, label: connLabel(e.label, 'out'), direction: 'out' }]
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
        if (e.to === briefNode.id && nodeById.get(e.from)) return [{ node: nodeById.get(e.from)!, label: connLabel(e.label, 'in'), direction: 'in' }]
        if (e.from === briefNode.id && nodeById.get(e.to)) return [{ node: nodeById.get(e.to)!, label: connLabel(e.label, 'out'), direction: 'out' }]
        return []
      })
    : []

  const layerLabel = layer === 'personal' ? 'Personal layer' : 'Team layer'

  return (
    <div className="app">
      <div className={`main-view ${sub ? 'is-hidden' : ''}`}>
        {boardView === 'canvas' && (
        <div
          ref={camera.viewportRef}
          className={`viewport tool-${tool} ${camera.dragging ? 'is-grabbing' : ''} ${camera.spacePan ? 'is-space-pan' : ''}`}
          {...camera.handlers}
          onPointerDownCapture={(e) => {
            const t = e.target as HTMLElement
            if (e.button !== 0 || t.closest('.toolbar') || t.closest('.node-handle')) return
            // Drawing a section (from the sidebar's Add) takes priority: drag a region to name it.
            // Box tool: dragging draws a box. Ctrl/Cmd + drag on empty canvas: marquee select. Each replaces panning.
            const kind = live.current.drawingSection
              ? 'section'
              : tool === 'box' && canEdit
                ? 'box'
                : tool === 'select' && (e.ctrlKey || e.metaKey) && !t.closest('[data-node-id]')
                  ? 'marquee'
                  : null
            if (!kind) return
            e.stopPropagation()
            e.currentTarget.setPointerCapture(e.pointerId)
            const w = worldAt(e)
            rectDrag.current = { kind, ...w }
            if (kind === 'box') setBoxDraft({ x: w.x, y: w.y, w: 0, h: 0 })
            else if (kind === 'marquee') setMarquee({ x: w.x, y: w.y, w: 0, h: 0 })
            else setSectionDraft({ x: w.x, y: w.y, w: 0, h: 0 })
          }}
          onPointerMoveCapture={(e) => {
            broadcastCursor(e)
            const s = rectDrag.current
            if (!s) return
            e.stopPropagation()
            const w = worldAt(e)
            const r = normalizeRect(s, w)
            if (s.kind === 'box') setBoxDraft(r)
            else if (s.kind === 'section') setSectionDraft(r)
            else setMarquee(r)
          }}
          onPointerUpCapture={(e) => {
            const s = rectDrag.current
            if (!s) return
            e.stopPropagation()
            rectDrag.current = null
            if (s.kind === 'section') {
              const r = sectionDraft
              setSectionDraft(null)
              setDrawingSection(false)
              if (r && isDrawnSection(r)) {
                const created = addSection(r, `Section ${sections.length + 1}`)
                setActiveSection(created.id)
              } else {
                showToast('Section too small — drag a larger area')
              }
              return
            }
            if (s.kind === 'marquee') {
              const r = marquee
              setMarquee(null)
              const ids = r && (r.w > 4 || r.h > 4) ? nodesInRect(store.getSnapshot(), r) : []
              setSelectedNodeId(ids.length ? ids[ids.length - 1] : null)
              setMulti(ids.length > 1 ? ids : [])
              return
            }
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
            if (tool === 'connect') {
              setLinkSource(null)
              return
            }
            if (canEdit && PLACE_TOOLS.has(tool)) {
              const at = worldAt(e)
              const board = store.getSnapshot()
              setTool('select')
              created(tool === 'node' ? newNodeAt(board, at.x, at.y) : newNoteAt(board, at.x, at.y, tool === 'text'), 'node', true)
              return
            }
            setSelectedNodeId(null)
            setMulti([])
            setSelectedBoxId(null)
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
            {peerCursors.length > 0 && <CursorLayer cursors={peerCursors} />}
            {staged && !staged.error && <ProposalLayer ghosts={staged.ghosts} board={snapshot} detailed={detailed} onAcceptBox={canSplitByBox(staged.ghosts) ? (id) => acceptProposal(id) : undefined} />}
            {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
            {guides.v.map((x) => <div key={`v${x}`} className="snap-guide v" style={{ left: x }} />)}
            {guides.h.map((y) => <div key={`h${y}`} className="snap-guide h" style={{ top: y }} />)}
            {boxDraft && <div className="cluster-draft" style={{ left: boxDraft.x, top: boxDraft.y, width: boxDraft.w, height: boxDraft.h }} />}
            {sectionDraft && (
              <div className="section-draft" style={{ left: sectionDraft.x, top: sectionDraft.y, width: sectionDraft.w, height: sectionDraft.h }}>
                <span className="section-draft-label">New section</span>
              </div>
            )}
            {sections.map((s) => (
              <div
                key={s.id}
                className={`section-region${activeSection === s.id ? ' is-active' : ''}`}
                style={{ left: s.x, top: s.y, width: s.w, height: s.h }}
                aria-hidden
              >
                <span className="section-region-label">{s.name}</span>
              </div>
            ))}
            {graph.clusters.map((c) => {
              const cov = coverage.perCluster.find((p) => p.cluster.id === c.id)!
              const bx = boxDragPos?.id === c.id ? boxDragPos.x : c.x
              const by = boxDragPos?.id === c.id ? boxDragPos.y : c.y
              return (
                <div
                  key={c.id}
                  data-cluster-id={c.id}
                  onContextMenu={onBoxMenu(c.id)}
                  className={`cluster ${c.unlocked ? '' : 'is-locked'}${canEdit && tool === 'select' ? ' is-draggable' : ''}${boxDragPos?.id === c.id ? ' is-dragging' : ''}${selectedBoxId === c.id ? ' is-selected' : ''}`}
                  style={{ left: bx, top: by, width: c.w, height: c.h, '--c': THEME_COLOR[c.theme] } as CSSProperties}
                  onPointerDown={(e) => {
                    // Drag the box (and the nodes inside it) when you press its frame with the Select tool.
                    // Presses on a node, the name field, or a resize handle are handled by those elements.
                    if (!canEdit || tool !== 'select') return
                    const t = e.target as HTMLElement
                    if (t.closest('[data-node-id]') || t.closest('.cluster-name') || t.closest('input') || t.closest('.cluster-resize')) return
                    setSelectedBoxId(c.id)
                    setSelectedNodeId(null)
                    setMulti([])
                    boxDrag.current = { id: c.id, x: c.x, y: c.y, childIds: live.current.graph.nodes.filter((n) => n.clusterId === c.id).map((n) => n.id) }
                    setBoxDragPos({ id: c.id, x: c.x, y: c.y })
                    camera.startItemDrag(boxDragId(c.id), e)
                  }}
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
                  {canEdit && selectedBoxId === c.id && (
                    <span
                      className="cluster-resize"
                      title="Drag to resize this box"
                      onPointerDown={(e) => startBoxResize(e, c.id)}
                    />
                  )}
                </div>
              )
            })}

            <svg className="edges" width={WORLD.w} height={WORLD.h}>
              {linkDrag && nodeById.get(linkDrag.from) && (
                <path className="link-draft" d={`M ${nodeById.get(linkDrag.from)!.x + NODE_W} ${nodeById.get(linkDrag.from)!.y + NODE_H / 2} L ${linkDrag.x} ${linkDrag.y}`} />
              )}
              <defs>
                <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" style={{ fill: 'var(--edge)' }} />
                </marker>
                <marker id="arrow-hi" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" style={{ fill: 'var(--emerald)' }} />
                </marker>
              </defs>
              {(() => {
                // Links route around other cards and unrelated boxes instead of running behind them.
                const edgeObstacles = {
                  nodes: graph.nodes.map((n) => ({ x: n.x, y: n.y, w: n.w ?? NODE_W, h: n.h ?? NODE_H })),
                  boxes: graph.clusters.map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h })),
                }
                return graph.edges.map((e) => {
                const a = nodeById.get(e.from)
                const b = nodeById.get(e.to)
                if (!a || !b) return null
                const hi = selectedNodeId === e.from || selectedNodeId === e.to
                const { d, mid } = edgeGeometry(a, b, edgeObstacles)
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
                })
              })()}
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
                    (selected || multi.includes(n.id)) && 'is-selected',
                    linkSource === n.id && 'is-link-source',
                    n.kind === 'note' && (n.type === 'Text' ? 'is-text' : 'is-sticky'),
                    cluster && !cluster.unlocked && 'fog-node',
                    bloomId === n.id && 'node-bloom',
                    activeFilter && !matchingIds.has(n.id) && 'is-faded',
                  ].filter(Boolean).join(' ')}
                  style={{ left: n.x, top: n.y, width: n.w ?? NODE_W, ...(n.h ? { height: n.h } : {}), '--status': STATUS_COLOR[status] } as CSSProperties}
                  tabIndex={0}
                  onFocus={(e) => {
                    // Tabbing onto a node selects it; a mouse press selects it in its own click handler (so Ctrl/Cmd+click can toggle).
                    if (e.currentTarget.matches(':focus-visible')) setSelectedNodeId(n.id)
                  }}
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
                      const ids = selection.includes(n.id) && selection.length > 1 ? selection : [n.id]
                      run(deleteNodes(ids), () => { setSelectedNodeId(null); setMulti([]) }, ids.length > 1 ? `Deleted ${ids.length} nodes. Press Ctrl+Z to undo.` : 'Deleted. Press Ctrl+Z to undo.')
                    } else ctx.onKeyDown({ kind: 'node', id: n.id })(e)
                  }}
                  onContextMenu={onNodeMenu(n.id)}
                  onPointerDown={(e) => {
                    if (canEdit && tool === 'select') camera.startItemDrag(n.id, e)
                    // Anything but the Hand tool keeps the pointer off the canvas pan, which would capture it and
                    // send the click to the canvas instead of this node (viewers, Connector, placement tools).
                    else if (tool !== 'hand') e.stopPropagation()
                  }}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (camera.wasDragged()) return
                    if (tool === 'connect' && canEdit) {
                      if (!linkSource) {
                        setLinkSource(n.id)
                        showToast('Now click the node to connect it to')
                      } else if (linkSource !== n.id) {
                        setLink({ from: linkSource, to: n.id, at: worldAt(e), screen: { x: e.clientX, y: e.clientY } })
                        setLinkSource(null)
                        setTool('select')
                      }
                      return
                    }
                    if (e.ctrlKey || e.metaKey) {
                      // Ctrl/Cmd + click adds or removes a node from the selection.
                      const next = selection.includes(n.id) ? selection.filter((x) => x !== n.id) : [...selection, n.id]
                      setSelectedNodeId(next.length ? next[next.length - 1] : null)
                      setMulti(next.length > 1 ? next : [])
                    } else {
                      setSelectedNodeId(n.id)
                      setMulti([])
                      setSelectedBoxId(null)
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    openBrief(n.id)
                  }}
                >
                  <div className="node-head">
                    {n.kind !== 'note' && <span className="node-status" title={STATUS_LABEL[status]} />}
                    {n.kind !== 'note' && <span className="node-type">{n.type}</span>}
                    {blockedIds.has(n.id) && <span className="node-blocked" title="Blocked by an unfinished dependency">⛔ Blocked</span>}
                    {detailed && n.comments.length > 0 && <span className="node-comments">💬 {n.comments.length}</span>}
                  </div>
                  {(() => {
                    const media = mediaKindOf(n)
                    if (!media) return null
                    const localImg = nodeImages[n.id]
                    const urlImg = media === 'image' && n.fields?.url && isImageUrl(n.fields.url) ? n.fields.url : null
                    const src = localImg || urlImg
                    const ph = placeholderPageUrl(media, mediaMeta(media).label)
                    return (
                      <div
                        className={`node-media${src ? ' has-image' : ''}`}
                        style={{ aspectRatio: String(ph.aspect) }}
                        onDragOver={canEdit && media === 'image' ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } : undefined}
                        onDrop={canEdit && media === 'image' ? (e) => {
                          e.preventDefault(); e.stopPropagation()
                          const f = e.dataTransfer.files?.[0]
                          if (f) void applyImageFile(n.id, f)
                        } : undefined}
                      >
                        <img src={src || ph.url} alt={src ? n.title : `${mediaMeta(media).label} placeholder`} draggable={false} loading="lazy" />
                        {canEdit && media === 'image' && !src && (
                          <button type="button" className="node-media-add" title="Add an image" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); pickImageFor(n.id) }}>
                            ＋ Add image
                          </button>
                        )}
                        {canEdit && media === 'image' && src && (
                          <button type="button" className="node-media-clear" title="Remove image" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); if (localImg) clearNodeImage(n.id); else run([{ op: 'update_node', id: n.id, patch: { fields: { url: null } } }]) }}>
                            ✕
                          </button>
                        )}
                      </div>
                    )
                  })()}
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
                  {(detailed || showTakeaways) && n.takeaway && <div className="node-takeaway">{n.takeaway}</div>}
                  {detailed && n.content && (
                    <div className="node-content">
                      {n.content.split(/\n{2,}/).map((para, i) => <p key={i}>{para}</p>)}
                    </div>
                  )}
                  {canEdit && tool === 'select' && selected && multi.length < 2 && (
                    <span
                      className="node-handle"
                      style={{ width: Math.max(18, 14 / camera.scale), height: Math.max(18, 14 / camera.scale), right: -Math.max(18, 14 / camera.scale) / 2 }}
                      role="presentation"
                      title="Drag to another node, or to empty space, to connect"
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        e.currentTarget.setPointerCapture(e.pointerId)
                        const w = worldAt(e)
                        setLinkDrag({ from: n.id, x: w.x, y: w.y })
                      }}
                      onPointerMove={(e) => {
                        if (!linkDrag) return
                        const w = worldAt(e)
                        setLinkDrag({ from: linkDrag.from, x: w.x, y: w.y })
                      }}
                      onPointerUp={(e) => {
                        if (!linkDrag) return
                        const from = linkDrag.from
                        setLinkDrag(null)
                        const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
                        const to = over && over !== from ? over : null
                        const at = worldAt(e)
                        const src = nodeById.get(from)
                        // Ignore a click on the handle that didn't go anywhere.
                        if (!to && src && Math.hypot(at.x - (src.x + NODE_W), at.y - (src.y + NODE_H / 2)) < 24) return
                        setLink({ from, to, at, screen: { x: e.clientX, y: e.clientY } })
                      }}
                    />
                  )}
                  {detailed && selected && <div className="node-hint">Double-click for brief · hold Shift for wheel</div>}
                  {canEdit && selected && n.kind !== 'note' && (
                    <span
                      className="node-resize"
                      title="Drag to resize"
                      onPointerDown={(e) => startNodeResize(e, n.id)}
                    />
                  )}
                </div>
              )
            })}
          </div>
        </div>
        )}

        {boardView === 'board' && (
          <BoardKanban
            columns={kanbanColumns}
            canEdit={canEdit}
            blockedIds={blockedIds}
            onOpen={openBrief}
            onSetStatus={onSetTaskStatus}
          />
        )}
        {boardView === 'list' && (
          <BoardList
            rows={listViewRows}
            sortKey={listSort.key}
            sortDir={listSort.dir}
            onSort={onSortList}
            onOpen={openBrief}
          />
        )}

        {boardView === 'timeline' && (
          <BoardTimeline
            nodes={graph.nodes}
            mode={timelineMode}
            onModeChange={setTimelineMode}
            canEdit={canEdit}
            onOpen={openBrief}
            onShiftDates={(nodeId, patch) => {
              // A3.5: a date drag is one update_node fields patch (one undo step).
              store.commit([{ op: 'update_node', id: nodeId, patch: { fields: patch } }])
            }}
          />
        )}

        <header className="hud-top">
          <div className="brand panel">
            <img className="brand-logo" src={knotIcon} alt="" />
            <span className="brand-name">KNOT</span>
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
            <button className="search-btn panel" onClick={() => setPaletteOpen(true)} aria-keyshortcuts="Meta+F Control+F" title="Search nodes, boxes and actions (⌘F)">
              <span aria-hidden className="search-ico">🔍</span>
              <span className="search-label">Search</span>
              <kbd className="search-kbd">⌘F</kbd>
            </button>
            <OnlineAvatars
              members={onlineMembers}
              meUserId={me.userId}
              cursors={liveBoard.cursors}
              onFlyTo={(userId) => {
                const c = liveBoard.cursors[userId]
                if (c) focusOn(c.x, c.y, camera.camRef.current.targetScale)
              }}
            />
            {canShare && (
              <button className="btn share-btn panel" onClick={() => setShareOpen(true)} title="Invite friends to this canvas">
                <span aria-hidden>👥</span>
                <span className="share-btn-label">Share</span>
              </button>
            )}
            <div className="segmented panel" role="group" aria-label="Board view">
              <button className={boardView === 'canvas' ? 'is-active' : ''} onClick={() => setBoardView('canvas')}>Canvas</button>
              <button className={boardView === 'board' ? 'is-active' : ''} onClick={() => setBoardView('board')}>Board</button>
              <button className={boardView === 'list' ? 'is-active' : ''} onClick={() => setBoardView('list')}>List</button>
              <button className={boardView === 'timeline' ? 'is-active' : ''} onClick={() => setBoardView('timeline')}>Timeline</button>
            </div>
            <button className="btn btn-primary panel" onClick={continueLearning}>🧭 Continue learning</button>
            <button className="btn panel review-btn" onClick={() => setShowReview((v) => !v)} aria-pressed={showReview}>
              🔁 Review{dueForReview.length > 0 ? ` · ${dueForReview.length}` : ''}
            </button>
            <div className="segmented panel">
              <button className={layer === 'personal' ? 'is-active' : ''} onClick={() => setLayer('personal')}>Personal</button>
              <button className={layer === 'team' ? 'is-active' : ''} onClick={() => setLayer('team')}>Team</button>
            </div>
          </div>
        </header>

        {boardView === 'canvas' && (
          <div className="filter-bar panel" role="group" aria-label="Filter nodes">
            {CANVAS_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={activeFilter === f.id ? 'is-active' : ''}
                aria-pressed={activeFilter === f.id}
                onClick={() => setActiveFilter((cur) => (cur === f.id ? null : f.id))}
              >
                {f.label}
              </button>
            ))}
            {activeFilter && (
              <button type="button" className="filter-clear" onClick={() => setActiveFilter(null)}>
                Clear
              </button>
            )}
          </div>
        )}

        {showCoverage && (
          <div
            className={`coverage-pop panel${coveragePos ? ' is-dragged' : ''}`}
            style={coveragePos ? { left: coveragePos.x, top: coveragePos.y } : undefined}
          >
            <div className="coverage-pop-head" onPointerDown={startCoverageDrag}>
              <h4>Coverage by box</h4>
              <button
                type="button"
                className="coverage-close"
                aria-label="Close coverage panel"
                onClick={() => setShowCoverage(false)}
              >
                ✕
              </button>
            </div>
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

        {showReview && (() => {
          const counts = reviewCounts(dueForReview)
          return (
            <div className="review-pop panel" role="region" aria-label="Review queue">
              <div className="review-head">
                <h4>Review queue</h4>
                <button type="button" className="coverage-close" aria-label="Close review queue" onClick={() => setShowReview(false)}>✕</button>
              </div>
              {dueForReview.length === 0 ? (
                <p className="review-empty">Nothing due. Mark a node “review” or “learning” to add it here.</p>
              ) : (
                <>
                  <p className="review-sub">{counts.review} to review · {counts.learning} still learning</p>
                  <button
                    type="button"
                    className="btn btn-primary review-start"
                    onClick={() => {
                      const first = dueForReview[0].node
                      setSelectedNodeId(first.id)
                      focusOn(first.x + NODE_W / 2, first.y + NODE_H / 2, 1)
                      bloom(first.id)
                      openBrief(first.id)
                    }}
                  >
                    Start review
                  </button>
                  <ul className="review-list">
                    {dueForReview.map(({ node, status }) => (
                      <li key={node.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedNodeId(node.id)
                            focusOn(node.x + NODE_W / 2, node.y + NODE_H / 2, 1)
                            bloom(node.id)
                          }}
                        >
                          <span className="review-dot" style={{ background: STATUS_COLOR[status] }} />
                          <span className="review-title">{node.title}</span>
                          <span className="review-status">{STATUS_LABEL[status]}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )
        })()}

        {pending && staged && (
          <div className="proposal-bar panel" role="region" aria-label="AI proposal">
            {staged.error ? (
              <span className="error">This proposal no longer fits the board: {staged.error}</span>
            ) : (
              <>
                <strong>AI proposal</strong>
                <span className="muted">{staged.ghosts.nodes.length} {staged.ghosts.nodes.length === 1 ? 'node' : 'nodes'}, {staged.ghosts.clusters.length} {staged.ghosts.clusters.length === 1 ? 'box' : 'boxes'}. Not on your board yet.</span>
                <button type="button" className="btn btn-primary" onClick={() => acceptProposal()}>Add all</button>
              </>
            )}
            <button type="button" className="btn" onClick={() => resolveProposal(pending, pending.acceptedNodes, false)}>Discard</button>
          </div>
        )}
        <Minimap graph={graph} camRef={camera.camRef} onJump={(wx, wy) => focusOn(wx, wy, camera.camRef.current.targetScale)} />
        <Toolbar tool={tool} onTool={setTool} canEdit={canEdit} onAskAi={() => window.dispatchEvent(new CustomEvent('kanvas:ask-ai'))} collapsed={toolbarCollapsed} onToggle={toggleToolbar} />
        <SectionSidebar
          sections={sections}
          canEdit={canEdit}
          collapsed={sectionsCollapsed}
          drawing={drawingSection}
          activeId={activeSection}
          onToggle={() => setSectionsCollapsed((v) => !v)}
          onJump={jumpToSection}
          onStartDraw={() => { setDrawingSection(true); setSectionsCollapsed(false); showToast('Drag a region on the canvas to make a section') }}
          onRename={renameSection}
          onRemove={removeSection}
          onHover={setActiveSection}
        />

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
            cluster={graph.clusters.find((c) => c.id === briefNode.clusterId)}
            onPatchText={(patch) => run([{ op: 'update_node', id: briefNode.id, patch }])}
            onAskAi={() => {
              // The chat window opens where the brief is; close the brief so it isn't hidden underneath.
              const ask = { id: briefNode.id, title: briefNode.title }
              setBriefNodeId(null)
              window.dispatchEvent(new CustomEvent('kanvas:ask-ai', { detail: { nodes: [ask] } }))
            }}
            status={effectiveStatus(briefNode)}
            layerLabel={layerLabel}
            connections={briefConnections}
            onClose={() => setBriefNodeId(null)}
            onSetStatus={(s) => setNodeStatus(briefNode.id, s)}
            busy={expanding}
            fileApi={files}
            onSpawn={(kind, snippet) => void expandNode(briefNode.id, kind, snippet)}
            onAddComment={(text) => addComment(briefNode.id, text)}
            onReplyComment={(parentId, text) => addComment(briefNode.id, text, parentId)}
            onResolveComment={(id) => resolveComment(briefNode.id, id)}
            onFocusNode={(id) => {
              const n = nodeById.get(id)
              if (!n) return
              focusOn(n.x + NODE_W / 2, n.y + NODE_H / 2)
              openBrief(id)
            }}
            canEdit={canEdit}
            onPatchFields={(patch) =>
              run([{ op: 'update_node', id: briefNode.id, patch: { fields: patch } }])
            }
            blocked={blockedIds.has(briefNode.id)}
            blockers={blockersOf(graph, briefNode.id)}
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
              blocked={blockedIds.has(n.id)}
              onJump={go}
              fileApi={files}
              onOpenBrief={() => { setLook(null); openBrief(n.id) }}
              onAskAssistant={() => {
                // U2: open the assistant (U11) with this node selected.
                setLook(null)
                window.dispatchEvent(new CustomEvent('kanvas:ask-ai', { detail: { nodes: [{ id: n.id, title: n.title }] } }))
              }}
            />
          </ExpandCard>
        )
      })()}
      {docNodeId && (() => {
        const dn = nodeById.get(docNodeId)
        if (!dn) return null
        return (
          <DocWindow
            key={docNodeId}
            title={dn.title}
            content={dn.content ?? ''}
            canEdit={canEdit}
            onClose={() => setDocNodeId(null)}
            onSave={(md) => run([{ op: 'update_node', id: docNodeId, patch: { content: md } }])}
            onExplain={ai?.assistant ? () => openExplain(docNodeId) : undefined}
            onAskAi={
              ai?.assistant
                ? async (instruction, currentMarkdown) =>
                    assistantText(
                      `You are editing the notes for "${dn.title}". Current notes (Markdown):\n\n${currentMarkdown || '(empty)'}\n\nInstruction: ${instruction}\n\nReturn ONLY the full updated notes as Markdown, no preamble.`,
                    )
                : undefined
            }
            onBriefTakeaway={
              ai?.assistant
                ? async (currentMarkdown) => {
                    const takeaway = await assistantText(
                      `Summarise these notes for "${dn.title}" into ONE clear sentence (the key takeaway). Return only the sentence.\n\n${currentMarkdown || '(empty)'}`,
                    )
                    if (takeaway) run([{ op: 'update_node', id: docNodeId, patch: { takeaway: takeaway.replace(/\s+/g, ' ').trim().slice(0, 280) } }])
                  }
                : undefined
            }
          />
        )
      })()}
      {explain && (() => {
        const en = nodeById.get(explain.nodeId)
        if (!en) return null
        return (
          <AiExplainWindow
            key={explain.nodeId}
            title={en.title}
            turns={explain.turns}
            busy={explainBusy}
            onAsk={(question) => void askExplain(explain.nodeId, question)}
            onClose={() => setExplain(null)}
          />
        )
      })()}
      {sourcesView && (
        <SourcesPopup title={sourcesView.title} sources={sourcesView.sources} api={files} onClose={() => setSourcesView(null)} />
      )}
      {shareOpen && project && sharing && (
        <ShareDialog api={{ sharing }} project={project} onClose={() => setShareOpen(false)} onChanged={() => { /* member list refreshes inside the dialog */ }} />
      )}
      {paletteOpen && (
        <CommandPalette
          items={buildCommands()}
          onClose={() => setPaletteOpen(false)}
          scopeBoxOf={(nodeCommandId) => {
            // U3: map a node command (node-<id>) to its box scope (box-<clusterId>).
            const nodeId = nodeCommandId.startsWith('node-') ? nodeCommandId.slice(5) : null
            const clusterId = nodeId ? graph.nodes.find((n) => n.id === nodeId)?.clusterId : null
            return clusterId ? `box-${clusterId}` : null
          }}
        />
      )}
      {link && (
        <ContextMenu
          x={link.screen.x}
          y={link.screen.y}
          label="Connection type"
          items={LINK_LABELS.map((label): MenuItem => ({
            id: label,
            label,
            onSelect: () => {
              const board = store.getSnapshot()
              if (link.to) run(connectNodes(link.from, link.to, label), undefined, `Connected: ${label}`)
              else created(branchOut(board, link.from, link.at.x, link.at.y - 30, label), 'node', true)
            },
          }))}
          onClose={() => setLink(null)}
        />
      )}
      {ctx.menu && <ContextMenu x={ctx.menu.x} y={ctx.menu.y} label={ctx.menu.target.kind === 'node' ? 'Node actions' : ctx.menu.target.kind === 'box' ? 'Box actions' : 'Canvas actions'} items={menuItems(ctx.menu.target)} onClose={ctx.close} />}
      <input
        ref={imageInputRef}
        type="file"
        accept={IMAGE_ACCEPT}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          const id = imageTargetId.current
          if (f && id) void applyImageFile(id, f)
          e.target.value = ''
          imageTargetId.current = null
        }}
      />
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
  /** An AI proposal to review on the canvas (ghost cards). Nothing is added until the user accepts. */
  proposal?: { jobId: string; batch: OpBatch; accept?: boolean }
  onProposalResolved?: (jobId: string, outcome: AiJobOutcome) => void
  /** The viewer's presence identity (U20-A). Defaults to a demo identity when signed out. */
  me?: import('./shared/realtime').PresenceSelf
}

/**
 * The canvas for one board (seam with the app shell: rendered at /board/:id).
 * Loads the board, keeps it in a BoardStore, and saves every edit as an op batch.
 */
export function BoardView({ boardId, api, focusNodeId, proposal, onProposalResolved, me = { userId: 'me', displayName: 'You' } }: BoardViewProps) {
  const [state, setState] = useState<
    { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; store: BoardStore; progress: ProgressStore; canEdit: boolean; project?: Project }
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
        let project: Project | undefined
        if (api.projects) {
          try {
            project = await api.projects.get(projectId)
            canEdit = can(project.role, 'edit')
          } catch {
            canEdit = false
          }
        }
        if (cancelled) return s.dispose()
        setActiveBoardStore(s)
        setState({ status: 'ready', store: s, progress: createProgressStore(api, boardId, progress), canEdit, project })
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
      proposal={proposal}
      onProposalResolved={onProposalResolved}
      ai={api.ai}
      files={api.files}
      realtime={api.realtime}
      me={me}
      project={state.project}
      sharing={api.sharing}
      comments={api.comments}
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
