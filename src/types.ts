/**
 * UI types for the canvas. Board content comes from the shared contract
 * (src/shared/types.ts); the View* types are what components render: shared
 * board data joined with the user's private progress, comments, and drag state.
 */
import type { ClusterTheme, MasteryStatus, NodeFields, NodeKind, NodeOrigin, QuizItem, SourceRef } from './shared/types'

export type {
  BoardSnapshot,
  Cluster,
  ClusterTheme,
  EdgeLabel,
  GraphEdge,
  GraphNode,
  Id,
  MasteryStatus,
  NodeFields,
  NodeKind,
  QuizItem,
  TaskStatus,
  TaskPriority,
  ChecklistItem,
} from './shared/types'

export interface NodeComment {
  author: string
  text: string
  timestamp?: string
  /** U26: optional threading + resolve (additive; real persistence is K7, handoff #141). */
  id?: string
  /** The comment this one replies to; absent = top-level. */
  parentId?: string
  resolved?: boolean
}

export interface ViewCluster {
  id: string
  name: string
  theme: ClusterTheme
  x: number
  y: number
  w: number
  h: number
  /** Fog of war, derived per user from progress (see store/view.ts). */
  unlocked: boolean
}

export interface ViewNode {
  id: string
  /** 'note' = sticky note or text label (not counted in coverage). */
  kind: NodeKind
  /** '' when the node isn't in a box. */
  clusterId: string
  title: string
  type: string
  /** Personal mastery (private, from the progress store). */
  status: MasteryStatus
  /** Team layer (read-only). */
  teamStatus?: MasteryStatus
  x: number
  y: number
  /** Explicit size in px (U1/K1). Absent = the default NODE_W/NODE_H. */
  w?: number
  h?: number
  takeaway: string
  content: string
  quiz?: QuizItem
  comments: NodeComment[]
  /** Per-kind structured fields (task status, dates, checklist, file/link). */
  fields?: NodeFields
  /** Where the node's content came from (AI grounding). */
  sources?: SourceRef[]
  /** Who proposed the node (AI/Friend), when it was AI-generated. Absent on human-made nodes. */
  origin?: NodeOrigin
}

export interface ViewEdge {
  id: string
  from: string
  to: string
  /** Display text: the vocabulary label, or customLabel for 'custom' edges. */
  label: string
}

export interface ViewGraph {
  clusters: ViewCluster[]
  nodes: ViewNode[]
  edges: ViewEdge[]
}

// ---- material sub-canvas ----
export type MaterialKind = 'ppt' | 'photo' | 'notes'
export type SubSortMode = 'sequence' | 'grid' | 'category'
export type SubStage = 'Input' | 'Core Concept' | 'Output'

export interface SubCanvasItem {
  id: string
  order: number
  stage: SubStage
  badge: string
  title: string
  desc: string
  accent: ClusterTheme
  x: number
  y: number
  /** Node this card came from. Container sub-canvases mix several nodes. */
  sourceNodeId: string
  sourceTitle: string
  /** U4: the source file this page came from, when the card maps to a real file page. */
  fileName?: string
  /** U4: 1-based page/slide number within `fileName`. */
  page?: number
  /** U4: the rendered page/slide image (signed URL from the file API, U16). Absent = show the text card. */
  imageUrl?: string
  /** Page aspect ratio (width / height), so the card thumbnail and the popup window match the page. Default 4/3. */
  aspect?: number
  /** True when `imageUrl` is a synthesized preview (title + text laid out like a page), not the real
   *  rendered slide/page. The real pixels need server-side page rasterization (handoff #186). */
  isPlaceholder?: boolean
}

export interface SubCanvasState {
  /** Node id (node scope) or cluster id (container scope). */
  nodeId: string
  scope: 'node' | 'container'
  title: string
  kind: MaterialKind
  sortMode: SubSortMode
  items: SubCanvasItem[]
}

// ---- radial wheel ----
export type WheelSlotId = MaterialKind | 'shortcut'
export type WheelDirection = 'up' | 'right' | 'down' | 'left'

export interface WheelSlot {
  id: WheelSlotId
  direction: WheelDirection
  label: string
  icon: string
}

export type CollabLayer = 'personal' | 'team'
