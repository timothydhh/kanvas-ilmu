/**
 * Timeline / Gantt math (A3.5). Pure, unit-tested without a DOM.
 *
 * A task or milestone with dates becomes a bar on a day grid. "Student mode"
 * and "project mode" share this geometry; they differ only in which date drives
 * a single-date item (a study item uses its due date; a project task spans
 * start→due). Dragging a bar maps a pixel delta back to a day delta, which the
 * caller turns into an `update_node { fields }` op.
 */
import type { IsoDate } from '../shared/types'
import type { ViewNode } from '../types'

export const DAY_MS = 24 * 60 * 60 * 1000

/** Parse YYYY-MM-DD or an ISO timestamp to a day-aligned epoch (UTC midnight), or null. */
export function dayStart(v: IsoDate | undefined): number | null {
  if (!v) return null
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v)
  const ms = d.getTime()
  if (Number.isNaN(ms)) return null
  return Math.floor(ms / DAY_MS) * DAY_MS
}

/** Whole days between two day-aligned epochs. */
export const daysBetween = (a: number, b: number): number => Math.round((b - a) / DAY_MS)

/** Epoch -> YYYY-MM-DD (UTC). */
export function toYmd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export interface TimelineBar {
  node: ViewNode
  /** Day-aligned start and end epochs (end is inclusive-of-day: a single-day item has start === end). */
  start: number
  end: number
}

/** A node is on the timeline if it is a task/milestone with at least a due or start date. */
export function hasDates(n: ViewNode): boolean {
  if (n.kind !== 'task' && n.kind !== 'milestone') return false
  return !!(n.fields?.startDate || n.fields?.dueDate)
}

/**
 * Build the bars. An item with both dates spans start→due; with only one date it
 * is a single-day bar on that date. Bars are sorted by start then end.
 */
export function timelineBars(nodes: readonly ViewNode[]): TimelineBar[] {
  const bars: TimelineBar[] = []
  for (const n of nodes) {
    if (!hasDates(n)) continue
    const s = dayStart(n.fields?.startDate)
    const d = dayStart(n.fields?.dueDate)
    const start = s ?? d! // at least one is set (hasDates)
    const end = d ?? s!
    bars.push({ node: n, start: Math.min(start, end), end: Math.max(start, end) })
  }
  return bars.sort((a, b) => a.start - b.start || a.end - b.end)
}

export interface TimelineRange {
  min: number
  max: number
  days: number
}

/** The day range covering every bar, padded by `padDays` on each side. Empty = a 14-day window from today. */
export function timelineRange(bars: readonly TimelineBar[], padDays = 2, today = Date.now()): TimelineRange {
  if (bars.length === 0) {
    const min = Math.floor(today / DAY_MS) * DAY_MS
    return { min, max: min + 14 * DAY_MS, days: 14 }
  }
  let min = bars[0].start
  let max = bars[0].end
  for (const b of bars) {
    if (b.start < min) min = b.start
    if (b.end > max) max = b.end
  }
  min -= padDays * DAY_MS
  max += padDays * DAY_MS
  return { min, max, days: daysBetween(min, max) }
}

/** Pixel x and width for a bar, given the range and the pixels-per-day scale. */
export function barGeometry(bar: TimelineBar, range: TimelineRange, pxPerDay: number): { x: number; width: number } {
  const x = daysBetween(range.min, bar.start) * pxPerDay
  const width = (daysBetween(bar.start, bar.end) + 1) * pxPerDay // +1 so a single day has visible width
  return { x, width }
}

/** How many whole days a pixel drag of `dx` represents. */
export const dragDays = (dx: number, pxPerDay: number): number => Math.round(dx / pxPerDay)

/** Shift a node's dates by `days`, returning the fields patch (only the dates it has). */
export function shiftDatesPatch(n: ViewNode, days: number): { startDate?: string; dueDate?: string } {
  const patch: { startDate?: string; dueDate?: string } = {}
  const s = dayStart(n.fields?.startDate)
  const d = dayStart(n.fields?.dueDate)
  if (s !== null) patch.startDate = toYmd(s + days * DAY_MS)
  if (d !== null) patch.dueDate = toYmd(d + days * DAY_MS)
  return patch
}
