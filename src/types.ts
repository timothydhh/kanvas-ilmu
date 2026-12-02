export type MasteryStatus = 'new' | 'learning' | 'mastered' | 'review'
export type ClusterTheme = 'emerald' | 'amber' | 'indigo' | 'teal'

export interface Cluster {
  id: string
  name: string
  theme: ClusterTheme
  x: number
  y: number
  w: number
  h: number
  /** Controls fog of war. */
  unlocked: boolean
}

export interface QuizItem {
  q: string
  options: string[]
  /** Zero-based index of the correct option. */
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
  /** Personal mastery layer. */
  status: MasteryStatus
  /** Aggregated team layer. */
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
