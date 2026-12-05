/**
 * Sections: named regions of the canvas you can jump to from the sidebar.
 *
 * A section is an *invisible box* — it draws nothing on the canvas in normal use,
 * only a thin outline + label while you are drawing or editing it. It's a
 * navigation aid, not board content, so it lives in the browser (localStorage,
 * per board) and needs no shared-contract change. Pure helpers here; the React
 * store wrapper is `useSections`.
 */

export interface Section {
  id: string
  name: string
  x: number
  y: number
  w: number
  h: number
}

/** A rectangle, normalised so w/h are positive regardless of drag direction. */
export function normalizeRect(a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number; w: number; h: number } {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }
}

/** A draw counts as a real section only when it's big enough to be useful. */
export const MIN_SECTION_SIZE = 60
export function isDrawnSection(r: { w: number; h: number }): boolean {
  return r.w >= MIN_SECTION_SIZE && r.h >= MIN_SECTION_SIZE
}

let counter = 0
export function newSectionId(): string {
  // crypto when present (browser), a counter fallback for tests / older runtimes.
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return `sec-${crypto.randomUUID()}`
  return `sec-${Date.now()}-${counter++}`
}

/** The world rectangle to fit when jumping to a section. */
export const sectionBounds = (s: Section): { x: number; y: number; w: number; h: number } => ({ x: s.x, y: s.y, w: s.w, h: s.h })

const KEY = (boardId: string) => `knot.sections.${boardId}`

/** Read a board's sections from storage. Never throws; returns [] on any problem. */
export function loadSections(boardId: string, storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): Section[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(KEY(boardId))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isSection)
  } catch {
    return []
  }
}

/** Write a board's sections to storage. Never throws (private mode / quota). */
export function saveSections(boardId: string, sections: readonly Section[], storage: Pick<Storage, 'setItem'> | undefined = safeStorage()): void {
  if (!storage) return
  try {
    storage.setItem(KEY(boardId), JSON.stringify(sections))
  } catch {
    /* private mode or quota: sections just don't persist */
  }
}

function isSection(v: unknown): v is Section {
  if (typeof v !== 'object' || v === null) return false
  const s = v as Record<string, unknown>
  return (
    typeof s.id === 'string' &&
    typeof s.name === 'string' &&
    typeof s.x === 'number' &&
    typeof s.y === 'number' &&
    typeof s.w === 'number' &&
    typeof s.h === 'number'
  )
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined
  } catch {
    return undefined
  }
}
