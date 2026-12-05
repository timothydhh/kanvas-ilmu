import { NODE_H, NODE_W } from '../theme'

/** Anything with a position, so the same curve works for board nodes and ghost nodes. A resized card has `w`/`h`. */
export interface Pos {
  x: number
  y: number
  w?: number
  h?: number
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** What an edge should keep clear of: other cards (strongly) and boxes neither end is in (lightly). */
export interface EdgeObstacles {
  nodes: readonly Rect[]
  boxes?: readonly Rect[]
}

type Side = 'right' | 'left' | 'bottom' | 'top'
const SIDES: readonly Side[] = ['right', 'left', 'bottom', 'top']
const NORMAL: Record<Side, [number, number]> = { right: [1, 0], left: [-1, 0], bottom: [0, 1], top: [0, -1] }

const rectOf = (p: Pos): Rect => ({ x: p.x, y: p.y, w: p.w ?? NODE_W, h: p.h ?? NODE_H })

function anchor(r: Rect, side: Side): [number, number] {
  switch (side) {
    case 'right': return [r.x + r.w, r.y + r.h / 2]
    case 'left': return [r.x, r.y + r.h / 2]
    case 'bottom': return [r.x + r.w / 2, r.y + r.h]
    case 'top': return [r.x + r.w / 2, r.y]
  }
}

interface Curve { x1: number; y1: number; c1x: number; c1y: number; c2x: number; c2y: number; x2: number; y2: number }

function curve(a: Rect, sa: Side, b: Rect, sb: Side): Curve {
  const [x1, y1] = anchor(a, sa)
  const [x2, y2] = anchor(b, sb)
  // A U-shaped link (both ends leave the same way) keeps a tight bend instead of a huge loop off the board.
  const k = sa === sb ? 90 : Math.max(50, Math.hypot(x2 - x1, y2 - y1) / 2.2)
  return { x1, y1, c1x: x1 + NORMAL[sa][0] * k, c1y: y1 + NORMAL[sa][1] * k, c2x: x2 + NORMAL[sb][0] * k, c2y: y2 + NORMAL[sb][1] * k, x2, y2 }
}

function at(c: Curve, t: number): [number, number] {
  const u = 1 - t
  return [
    u * u * u * c.x1 + 3 * u * u * t * c.c1x + 3 * u * t * t * c.c2x + t * t * t * c.x2,
    u * u * u * c.y1 + 3 * u * u * t * c.c1y + 3 * u * t * t * c.c2y + t * t * t * c.y2,
  ]
}

const inside = (r: Rect, x: number, y: number, pad: number) => x > r.x - pad && x < r.x + r.w + pad && y > r.y - pad && y < r.y + r.h + pad
const contains = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

const SAMPLES = 24

/** How bad a curve is: cards it runs behind count a lot, unrelated boxes it crosses a little, then its length. */
function cost(c: Curve, a: Rect, b: Rect, obstacles: EdgeObstacles): number {
  const pts: [number, number][] = []
  for (let i = 1; i < SAMPLES; i++) pts.push(at(c, i / SAMPLES))
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [x, y] of pts) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y) }
  // Padded like the hit test below, so a straight line grazing a card still counts.
  const near = (r: Rect) => r.x - 8 < maxX && r.x + r.w + 8 > minX && r.y - 8 < maxY && r.y + r.h + 8 > minY
  let score = 0
  // Its own ends: a curve that doubles back through the card it starts or ends at is as bad as hitting another.
  for (const end of [a, b]) if (pts.slice(2, -2).some(([x, y]) => inside(end, x, y, -4))) score += 1000
  for (const r of obstacles.nodes) {
    if (r === a || r === b || (r.x === a.x && r.y === a.y) || (r.x === b.x && r.y === b.y) || !near(r)) continue
    if (pts.some(([x, y]) => inside(r, x, y, 8))) score += 1000
  }
  for (const box of obstacles.boxes ?? []) {
    if (contains(box, a) || contains(box, b) || !near(box)) continue
    if (pts.some(([x, y]) => inside(box, x, y, 0))) score += 150
  }
  let len = 0
  let [px, py] = [c.x1, c.y1]
  for (const [x, y] of [...pts, [c.x2, c.y2] as [number, number]]) { len += Math.hypot(x - px, y - py); [px, py] = [x, y] }
  return score + len
}

/** The usual curve: facing sides, left/right when the cards are side by side, top/bottom otherwise. */
function facing(a: Rect, b: Rect): [Side, Side] {
  if (b.x > a.x + a.w + 20) return ['right', 'left']
  if (b.x + b.w + 20 < a.x) return ['left', 'right']
  return b.y > a.y ? ['bottom', 'top'] : ['top', 'bottom']
}

/**
 * Cubic Bézier between two nodes. Without obstacles it joins the facing sides. With them it tries every pair of
 * sides and keeps the curve that runs behind the fewest other cards and crosses the fewest unrelated boxes, so a
 * link stays visible instead of disappearing under a card.
 */
export function edgeGeometry(a: Pos, b: Pos, obstacles?: EdgeObstacles) {
  const ra = rectOf(a)
  const rb = rectOf(b)
  const [fa, fb] = facing(ra, rb)
  let best = curve(ra, fa, rb, fb)
  if (obstacles) {
    // The facing curve wins ties, so a clean board looks the same as before.
    let bestCost = cost(best, ra, rb, obstacles) - 1
    for (const sa of SIDES) {
      for (const sb of SIDES) {
        if (sa === fa && sb === fb) continue
        const c = curve(ra, sa, rb, sb)
        const s = cost(c, ra, rb, obstacles)
        if (s < bestCost) { best = c; bestCost = s }
      }
    }
  }
  const c = best
  return {
    d: `M ${c.x1} ${c.y1} C ${c.c1x} ${c.c1y}, ${c.c2x} ${c.c2y}, ${c.x2} ${c.y2}`,
    mid: { x: (c.x1 + 3 * c.c1x + 3 * c.c2x + c.x2) / 8, y: (c.y1 + 3 * c.c1y + 3 * c.c2y + c.y2) / 8 },
  }
}
