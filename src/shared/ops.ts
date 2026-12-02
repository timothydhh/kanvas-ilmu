/**
 * C-1 Graph operations (shared contract, PRD §7.1).
 *
 * Author: Track A (Canvas & UX). Reviewer: Track B (Backend & AI).
 * STATUS: starter draft of the types only. Track A implements `applyOps`,
 * `invertOps` and `validateBatch` here; the server imports the same functions,
 * so client and server always agree on what a valid batch is.
 */

import type { BoardSnapshot, Cluster, ClusterTheme, EdgeLabel, GraphNode, Id, NodeFields, NodeKind } from './types'

/** Bump on any breaking change to `Op` or `OpBatch`. */
export const OP_SCHEMA_VERSION = 1

export type Op =
  | { op: 'add_cluster'; id: Id; name: string; theme: ClusterTheme; x: number; y: number; w: number; h: number }
  | { op: 'update_cluster'; id: Id; patch: Partial<Omit<Cluster, 'id'>> }
  | { op: 'delete_cluster'; id: Id; keepNodes: boolean }
  | {
      op: 'add_node'
      id: Id
      clusterId: Id | null
      kind: NodeKind
      title: string
      x: number
      y: number
      /** Remaining optional node data (takeaway, content, sources, fields…). */
      data?: Partial<Omit<GraphNode, 'id' | 'clusterId' | 'kind' | 'title' | 'x' | 'y'>>
      fields?: NodeFields
    }
  | { op: 'update_node'; id: Id; patch: Partial<Omit<GraphNode, 'id'>> }
  | { op: 'move_nodes'; moves: { id: Id; x: number; y: number }[] }
  | { op: 'delete_node'; id: Id }
  | { op: 'add_edge'; id: Id; from: Id; to: Id; label: EdgeLabel; customLabel?: string }
  | { op: 'delete_edge'; id: Id }

export type OpName = Op['op']

export type BatchAuthor =
  | { type: 'user'; id: Id }
  /** id = AI job id. */
  | { type: 'ai'; id: Id }
  /** id = import job id. */
  | { type: 'import'; id: Id }

export type BatchState = 'proposed' | 'applied' | 'rejected'

export interface OpBatch {
  /** Client-generated UUID. The server treats re-sends of the same id as no-ops (idempotent). */
  batchId: Id
  schemaVersion: number
  boardId: Id
  author: BatchAuthor
  ops: Op[]
  /** AI batches start as 'proposed' and only apply when accepted. */
  state: BatchState
  /** Board version the client had when it made this batch. */
  baseVersion: number
  createdAt: string
}

/** Validation failures, shared by client and server. */
export type BatchErrorCode =
  | 'unknown_schema_version'
  | 'duplicate_id'
  | 'missing_node'
  | 'missing_cluster'
  | 'missing_edge'
  | 'cycle'
  | 'limit_exceeded'
  | 'invalid_value'

export interface BatchError {
  code: BatchErrorCode
  /** Index into `ops`. */
  opIndex: number
  message: string
}

/** Signatures Track A implements in this file. */
export type ApplyOps = (board: BoardSnapshot, ops: Op[]) => BoardSnapshot
/** Returns ops that undo `ops` when applied to the board produced by them. */
export type InvertOps = (before: BoardSnapshot, ops: Op[]) => Op[]
export type ValidateBatch = (board: BoardSnapshot, batch: OpBatch) => BatchError[]
