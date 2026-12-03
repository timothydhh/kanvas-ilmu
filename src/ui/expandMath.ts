/** The geometry behind the "expand like Quick Look" animation (FLIP). Pure, so it is testable without a browser. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** The transform that makes `to` look like `from`: apply it first, then animate it away to expand `from` into `to`. Use `transform-origin: 0 0`. */
export function flipTransform(from: Rect, to: Rect): { x: number; y: number; sx: number; sy: number } {
  return {
    x: from.x - to.x,
    y: from.y - to.y,
    sx: to.width > 0 ? from.width / to.width : 1,
    sy: to.height > 0 ? from.height / to.height : 1,
  }
}

export const cssTransform = (t: { x: number; y: number; sx: number; sy: number }) => `translate(${t.x}px, ${t.y}px) scale(${t.sx}, ${t.sy})`

/** The size of the expanded card for a given window: big, but never edge to edge. */
export function expandedSize(viewportW: number, viewportH: number): { width: number; height: number } {
  return { width: Math.min(960, Math.round(viewportW * 0.92)), height: Math.min(760, Math.round(viewportH * 0.84)) }
}

/**
 * Is this the target of a key press in a field where the user is typing? Space and the arrow keys must reach it
 * unchanged. Duck-typed on `tagName` / `isContentEditable` so it works on any element and is testable without a DOM.
 */
export function isEditableTarget(target: unknown): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null
  if (!el || typeof el !== 'object') return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true
}
