/**
 * C-1 Graph model (shared contract).
 *
 * Author: Track A (Canvas & UX). Reviewer: Track B (Backend & AI).
 * STATUS: starter draft written by Track B so C-2/C-3 can compile. Track A owns
 * this file and is expected to reshape it.
 *
 * These are the persisted board types. The prototype's `src/types.ts` stays as
 * the UI model until Track A migrates the app onto this file.
 */

export type Id = string
/** ISO-8601 timestamp, e.g. "2026-12-02T10:00:00Z". */
export type IsoDate = string

export type ClusterTheme = 'emerald' | 'amber' | 'indigo' | 'teal'

/** PRD §5.3 PM1. Kind decides which fields a node shows. */
export type NodeKind = 'concept' | 'task' | 'milestone' | 'note' | 'file' | 'link'

/** Fixed edge vocabulary (PRD §8.3 step 3). `custom` keeps hand-written labels. */
export type EdgeLabel =
  | 'prerequisite of'
  | 'used in'
  | 'example of'
  | 'part of'
  | 'contrasts with'
  | 'blocks'
  | 'custom'

/** Edge labels that must never form a cycle (PRD §7.1). */
export const ACYCLIC_EDGE_LABELS: readonly EdgeLabel[] = ['prerequisite of', 'blocks']

/** Personal mastery. Stored per user, never on the shared board (PRD §7.2 user_node_progress). */
export type MasteryStatus = 'new' | 'learning' | 'mastered' | 'review'

export type TaskStatus = 'todo' | 'in_progress' | 'blocked' | 'done'
export type TaskPriority = 'low' | 'medium' | 'high'

/**
 * What a source is (LX26): an uploaded file, a student note, an AI addition, or an external reference.
 * Only 'file' is written so far; the others need a ref without a `fileId` (and a `url`), which is a follow-up.
 */
export type SourceKind = 'file' | 'note' | 'ai' | 'external'

/** Where a node's content came from (PRD §8.3 step 7). */
export interface SourceRef {
  fileId: Id
  /** 1-based page or slide number. */
  page?: number
  quote?: string
  /** Absent on refs written before LX26; read those as 'file'. */
  kind?: SourceKind
}

/** Who proposed a node and whether it rests on the student's material (Friend FR12, LX25). */
export interface NodeOrigin {
  /** 'friend' for a Friend chat proposal, 'ai' for any other AI job. */
  by: 'friend' | 'ai'
  /** The Friend message that proposed the node, for find-by-conversation. */
  messageId?: Id
  /** False for general knowledge, such as a map from a topic: the UI shows "Suggested by Friend" until a source is attached. */
  grounded: boolean
}

export interface QuizItem {
  q: string
  options: string[]
  /** Zero-based index of the correct option. */
  answer: number
}

export interface ChecklistItem {
  id: Id
  text: string
  done: boolean
}

/** Optional per-kind fields. Unused fields are simply absent. */
export interface NodeFields {
  // concept
  quiz?: QuizItem[]
  // task / milestone (PRD §5.3 PM2)
  assignees?: Id[]
  taskStatus?: TaskStatus
  startDate?: IsoDate
  dueDate?: IsoDate
  priority?: TaskPriority
  checklist?: ChecklistItem[]
  // file / link
  fileId?: Id
  url?: string
}

export interface Cluster {
  id: Id
  name: string
  theme: ClusterTheme
  x: number
  y: number
  w: number
  h: number
}

export interface GraphNode {
  id: Id
  /** null = loose node on the canvas, not inside a box. */
  clusterId: Id | null
  kind: NodeKind
  title: string
  /** Free-form subtitle, e.g. "Technique". */
  type?: string
  takeaway?: string
  content?: string
  x: number
  y: number
  /** Optional explicit size in px (K1). Absent = the canvas default size. 40–4000 each. */
  w?: number
  h?: number
  sources?: SourceRef[]
  /** Set on nodes an AI job proposed. Absent on nodes people made. */
  origin?: NodeOrigin
  fields?: NodeFields
}

export interface GraphEdge {
  id: Id
  from: Id
  to: Id
  label: EdgeLabel
  /** Only used when label is 'custom'. */
  customLabel?: string
}

/** The full content of one board at a given version. */
export interface BoardSnapshot {
  clusters: Cluster[]
  nodes: GraphNode[]
  edges: GraphEdge[]
}
