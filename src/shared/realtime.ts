/**
 * K6 (PRD-final): the live channel for a board. Author: Track B. Reviewers: Track A.
 *
 * Everyone viewing a board joins the private Supabase Realtime channel `board:<boardId>`. Only members of
 * the board's project (viewer and up) may join; RLS on `realtime.messages` enforces it
 * (supabase/migrations/20261205000000_realtime_board_channel.sql).
 *
 * - `ops` (server → clients): sent after a batch is saved. Apply it when `version` is your version + 1; on any
 *   gap, refetch the board. Your own batches come back too: skip them by `batch.batchId`.
 * - `cursor` (client → clients): where a teammate's pointer is, in board coordinates, or `null` when it left.
 * - presence: who is on the board right now, with their profile.
 *
 * Runs in the browser and the server: no DOM or Node APIs here.
 */
import type { OpBatch } from './ops'
import type { Id } from './types'

/** The Realtime topic for a board's live channel. */
export const boardTopic = (boardId: Id) => `board:${boardId}`

/** A teammate's saved batch, as the server broadcasts it. */
export interface RemoteOps {
  batch: OpBatch
  /** The board's version after this batch. */
  version: number
}

/** A teammate's pointer, in board coordinates. `pos: null` means it left the canvas. */
export interface CursorUpdate {
  userId: Id
  pos: { x: number; y: number } | null
}

/** One person on the board, from presence. */
export interface PresenceInfo {
  userId: Id
  displayName: string
  nickname?: string
  avatarUrl?: string
  /** From `colorFor(userId)`, so everyone sees the same colour for the same person. */
  color: string
}

/** Your own presence: `color` is derived for you. */
export type PresenceSelf = Omit<PresenceInfo, 'color'>

export type LiveStatus = 'connecting' | 'live' | 'offline'

export interface BoardChannelHandlers {
  onOps?(event: RemoteOps): void
  /** Everyone on the board, including you, each time someone joins, leaves or changes. */
  onPresence?(people: PresenceInfo[]): void
  onCursor?(update: CursorUpdate): void
  onStatus?(status: LiveStatus): void
}

export interface BoardChannel {
  /** Throttled to `CURSOR_MAX_PER_SECOND`; the last position is always sent. `null` when the pointer leaves. */
  sendCursor(pos: { x: number; y: number } | null): void
  /** Leave the channel. Safe to call twice. */
  leave(): void
}

export interface RealtimeApi {
  joinBoard(boardId: Id, me: PresenceSelf, handlers: BoardChannelHandlers): BoardChannel
}

export const CURSOR_MAX_PER_SECOND = 20

/** Eight colours that read on light and dark canvases. */
export const PRESENCE_COLORS = ['#e5484d', '#f76b15', '#ffc53d', '#30a46c', '#12a594', '#0090ff', '#6e56cf', '#d6409f'] as const

/** A stable colour per user (FNV-1a hash of the id). */
export function colorFor(userId: Id): string {
  let h = 0x811c9dc5
  for (let i = 0; i < userId.length; i++) {
    h ^= userId.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return PRESENCE_COLORS[(h >>> 0) % PRESENCE_COLORS.length]
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Shape check for an incoming `ops` payload (the batch itself still goes through `checkBatch` before applying). */
export function isRemoteOps(v: unknown): v is RemoteOps {
  return isObj(v) && Number.isInteger(v.version) && isObj(v.batch) && typeof v.batch.batchId === 'string' && Array.isArray(v.batch.ops)
}

/** Shape check for an incoming `cursor` payload. */
export function isCursorUpdate(v: unknown): v is CursorUpdate {
  return isObj(v) && typeof v.userId === 'string' && (v.pos === null || (isObj(v.pos) && isNum(v.pos.x) && isNum(v.pos.y)))
}
