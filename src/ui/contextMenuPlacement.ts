/** Where to put a context menu so it stays fully inside the viewport. Pure, so it can be tested. */
export function placeMenu(x: number, y: number, width: number, height: number, viewportW: number, viewportH: number, margin = 8): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewportW - width - margin)
  const maxTop = Math.max(margin, viewportH - height - margin)
  // Prefer opening toward the bottom-right of the pointer; flip toward the other side when it doesn't fit.
  const left = x + width + margin > viewportW ? Math.max(margin, x - width) : x
  const top = y + height + margin > viewportH ? Math.max(margin, y - height) : y
  return { left: Math.min(Math.max(left, margin), maxLeft), top: Math.min(Math.max(top, margin), maxTop) }
}

/** The next enabled index when moving through a menu (wraps around). `-1` if none can be selected. */
export function nextEnabled(disabled: readonly boolean[], from: number, step: 1 | -1): number {
  const n = disabled.length
  for (let i = 1; i <= n; i++) {
    const idx = (((from + step * i) % n) + n) % n
    if (!disabled[idx]) return idx
  }
  return -1
}
