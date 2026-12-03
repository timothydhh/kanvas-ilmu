/** Pure logic behind the dashboard (A0.5): folder tree, drag-and-drop plans, thumbnails, labels. No React. */
import type { Folder, Project } from '../shared/api'
import type { BoardSnapshot, Id } from '../shared/types'

// ---------------------------------------------------------------- folder tree

export interface FolderNode {
  folder: Folder
  children: FolderNode[]
  depth: number
}

/** Nested, sorted by `order`. Folders whose parent isn't in the list are shown at the top level. */
export function buildFolderTree(folders: readonly Folder[]): FolderNode[] {
  const ids = new Set(folders.map((f) => f.id))
  const byParent = new Map<Id | null, Folder[]>()
  for (const f of folders) {
    const key = f.parentId && ids.has(f.parentId) ? f.parentId : null
    byParent.set(key, [...(byParent.get(key) ?? []), f])
  }
  const walk = (parent: Id | null, depth: number): FolderNode[] =>
    (byParent.get(parent) ?? [])
      .sort((a, b) => a.order - b.order)
      .map((folder) => ({ folder, depth, children: walk(folder.id, depth + 1) }))
  return walk(null, 0)
}

export interface FolderOption {
  /** null = top level. */
  id: Id | null
  label: string
  depth: number
  disabled: boolean
}

/**
 * Flat list of places to move something to, in tree order, for a "Move to…" list.
 * `exclude` is a folder being moved: it and everything inside it are disabled.
 */
export function folderOptions(folders: readonly Folder[], topLabel: string, exclude?: Id): FolderOption[] {
  const out: FolderOption[] = [{ id: null, label: topLabel, depth: 0, disabled: false }]
  const walk = (nodes: FolderNode[], blocked: boolean) => {
    for (const n of nodes) {
      const dis = blocked || n.folder.id === exclude
      out.push({ id: n.folder.id, label: n.folder.name, depth: n.depth + 1, disabled: dis })
      walk(n.children, dis)
    }
  }
  walk(buildFolderTree(folders), false)
  return out
}

/** Root → folder, for the breadcrumb. */
export function folderPath(folders: readonly Folder[], id: Id | null): Folder[] {
  const out: Folder[] = []
  for (let cur = id; cur; ) {
    const f = folders.find((k) => k.id === cur)
    if (!f || out.includes(f)) break
    out.unshift(f)
    cur = f.parentId
  }
  return out
}

// ---------------------------------------------------------------- drag and drop

export type DropZone = 'before' | 'inside' | 'after'

/** Top third = before, bottom third = after, middle = inside. */
export function dropZone(offsetY: number, height: number): DropZone {
  const r = height > 0 ? offsetY / height : 0.5
  return r < 1 / 3 ? 'before' : r > 2 / 3 ? 'after' : 'inside'
}

export interface FolderUpdate {
  id: Id
  parentId: Id | null
  order: number
}

/**
 * What to change when folder `dragId` is dropped on `targetId`.
 * Returns the full new numbering of the destination siblings (0..n-1), or null if the drop is not allowed
 * (onto itself, or into its own subtree).
 */
export function planFolderDrop(folders: readonly Folder[], dragId: Id, targetId: Id, zone: DropZone): FolderUpdate[] | null {
  const drag = folders.find((f) => f.id === dragId)
  const target = folders.find((f) => f.id === targetId)
  if (!drag || !target || dragId === targetId) return null
  if (folderPath(folders, target.id).some((f) => f.id === dragId)) return null // target is inside drag

  const parentId = zone === 'inside' ? target.id : target.parentId
  const siblings = folders.filter((f) => f.parentId === parentId && f.id !== dragId).sort((a, b) => a.order - b.order)
  let at = siblings.length // 'inside' appends
  if (zone !== 'inside') at = siblings.findIndex((f) => f.id === targetId) + (zone === 'after' ? 1 : 0)
  const next = [...siblings.slice(0, at), drag, ...siblings.slice(at)]
  return next.map((f, order) => ({ id: f.id, parentId, order })).filter((u) => {
    const cur = folders.find((f) => f.id === u.id)!
    return cur.parentId !== u.parentId || cur.order !== u.order
  })
}

// ---------------------------------------------------------------- thumbnails

export interface Thumb {
  width: number
  height: number
  boxes: { x: number; y: number; w: number; h: number; theme: string }[]
  dots: { x: number; y: number }[]
}

/** A tiny scaled-down map of the board, as plain shapes for an SVG. */
export function thumbnail(snapshot: BoardSnapshot, width = 200, height = 120, pad = 8): Thumb {
  const xs: number[] = []
  const ys: number[] = []
  for (const c of snapshot.clusters) xs.push(c.x, c.x + c.w), ys.push(c.y, c.y + c.h)
  for (const n of snapshot.nodes) xs.push(n.x, n.x + 210), ys.push(n.y, n.y + 92)
  if (!xs.length) return { width, height, boxes: [], dots: [] }
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
  const s = Math.min((width - pad * 2) / Math.max(1, maxX - minX), (height - pad * 2) / Math.max(1, maxY - minY))
  const ox = (width - (maxX - minX) * s) / 2 - minX * s
  const oy = (height - (maxY - minY) * s) / 2 - minY * s
  return {
    width,
    height,
    boxes: snapshot.clusters.map((c) => ({ x: c.x * s + ox, y: c.y * s + oy, w: c.w * s, h: c.h * s, theme: c.theme })),
    dots: snapshot.nodes.map((n) => ({ x: (n.x + 105) * s + ox, y: (n.y + 46) * s + oy })),
  }
}

// ---------------------------------------------------------------- labels

export function initials(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
}

export type RelativeTime = { unit: 'now' | 'minute' | 'hour' | 'day' | 'date'; count: number }

/** Coarse "time ago" for a card. Beyond 30 days the caller shows the date. */
export function relativeTime(iso: string, now: number): RelativeTime {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (s < 60) return { unit: 'now', count: 0 }
  if (s < 3600) return { unit: 'minute', count: Math.floor(s / 60) }
  if (s < 86400) return { unit: 'hour', count: Math.floor(s / 3600) }
  if (s < 86400 * 30) return { unit: 'day', count: Math.floor(s / 86400) }
  return { unit: 'date', count: 0 }
}

// ---------------------------------------------------------------- pinned, recent, today

export const pinnedProjects = (projects: readonly Project[]): Project[] =>
  projects.filter((p) => p.pinned).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

/** Most recently edited, leaving out `exclude` (e.g. pinned ones that already have a row). */
export function recentProjects(projects: readonly Project[], limit: number, exclude: readonly Project[] = []): Project[] {
  const skip = new Set(exclude.map((p) => p.id))
  return projects.filter((p) => !skip.has(p.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit)
}

export interface Upcoming {
  project: Project
  kind: 'exam' | 'deadline'
  /** Whole calendar days from today (local time): 0 = today, negative = overdue. */
  days: number
}

/** Whole days since 1970 for a `YYYY-MM-DD` calendar day. Pure arithmetic, so no time zone can shift it. */
function dayNumber(year: number, month1: number, day: number): number {
  return Math.round(Date.UTC(year, month1 - 1, day) / 86400000)
}

/** Exam dates and deadlines are calendar days; an older full timestamp is read by its first ten characters. */
function parseCalendarDay(stored: string | undefined): number | null {
  const m = stored ? /^(\d{4})-(\d{2})-(\d{2})/.exec(stored) : null
  return m ? dayNumber(+m[1], +m[2], +m[3]) : null
}

/** A missed deadline stays actionable for a week; after that the project card is the place for it. */
export const OVERDUE_WINDOW_DAYS = 7

/**
 * What Today shows: exams from today onward, and deadlines from today onward plus a short overdue window.
 * A finished exam isn't "overdue", so it never appears. Upcoming comes first (today, tomorrow, …), then
 * overdue deadlines, most recent first, so a row cap can never hide what's next.
 */
export function upcomingDates(projects: readonly Project[], now: number, horizonDays = 14): Upcoming[] {
  const d = new Date(now)
  const today = dayNumber(d.getFullYear(), d.getMonth() + 1, d.getDate()) // today's date where the user is
  const out: Upcoming[] = []
  for (const project of projects) {
    for (const [kind, stored] of [['exam', project.examDate], ['deadline', project.deadline]] as const) {
      const day = parseCalendarDay(stored)
      if (day === null) continue
      const days = day - today
      const earliest = kind === 'deadline' ? -OVERDUE_WINDOW_DAYS : 0
      if (days >= earliest && days <= horizonDays) out.push({ project, kind, days })
    }
  }
  const rank = (u: Upcoming) => (u.days >= 0 ? u.days : 1000 - u.days) // upcoming ascending, then overdue nearest-first
  return out.sort((a, b) => rank(a) - rank(b))
}

/**
 * Should the card fetch the board to draw its own thumbnail? Not when the server gave a `thumbnailUrl`
 * (saves a `boards.list` and a `boards.get` per card), unless that image failed to load.
 */
export function needsSnapshot(thumbnailUrl: string | undefined, failedUrl: string | null): boolean {
  return !thumbnailUrl || failedUrl === thumbnailUrl
}

/**
 * A stored calendar day (`YYYY-MM-DD`) in the viewer's format, e.g. "Dec 10, 2026". Built as local midnight of
 * that day, never `new Date('2026-12-10')` (UTC midnight, which shows the day before west of UTC).
 */
export function formatCalendarDay(day: string, locale?: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day)
  if (!m) return day
  return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' })
}
