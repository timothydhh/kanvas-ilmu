export type MasteryStatus = 'belum' | 'belajar' | 'paham' | 'ulang'
export type ClusterTheme = 'emerald' | 'amber' | 'indigo' | 'teal'

export interface Cluster {
  id: string
  name: string
  theme: ClusterTheme
  x: number
  y: number
  w: number
  h: number
  unlocked: boolean
}

export interface QuizItem {
  q: string
  options: string[]
  answer: number
}

export interface NodeComment {
  author: string
  text: string
  timestamp?: string
}

export interface GraphNode {
  id: string
  clusterId: string
  title: string
  type: string
  status: MasteryStatus
  teamStatus?: MasteryStatus
  x: number
  y: number
  takeaway: string
  content: string
  quiz?: QuizItem
  comments: NodeComment[]
}

export interface GraphEdge {
  id: string
  from: string
  to: string
  label: string
}

export interface KnowledgeGraph {
  clusters: Cluster[]
  nodes: GraphNode[]
  edges: GraphEdge[]
}

// ---- Sub-canvas portal model ----
export type MaterialKind = 'ppt' | 'photo' | 'notes'
export type SubSortMode = 'sequence' | 'grid' | 'category'

export interface SubCanvasItem {
  id: string
  order: number
  stage: 'Input' | 'Konsep Inti' | 'Output'
  badge: string
  title: string
  desc: string
  accent: ClusterTheme
  x: number
  y: number
}

export interface SubCanvasState {
  nodeId: string
  kind: MaterialKind
  sortMode: SubSortMode
  items: SubCanvasItem[]
}

// ---- Radial wheel ----
export type WheelSlotId = 'ppt' | 'photo' | 'notes' | 'shortcut'
export type WheelDirection = 'up' | 'right' | 'down' | 'left'

export interface WheelSlot {
  id: WheelSlotId
  direction: WheelDirection
  label: string
  icon: string
}

/**
 * Per-node wheel configuration. Each node owns an independent wheel state
 * (remembered selection) and inherits theming from its cluster/container.
 * Slots default to the 4 base actions but can be overridden per node.
 */
export interface NodeWheelConfig {
  nodeId: string
  clusterId: string
  theme: ClusterTheme
  slots: WheelSlot[]
  lastSelected: WheelDirection | null
}

export type CollabLayer = 'pribadi' | 'kelompok'
