import { NODE_H, NODE_W } from '../theme'

/** Anything with a position, so the same curve works for board nodes and ghost nodes. */
export interface Pos {
  x: number
  y: number
}

/** Cubic Bézier between two nodes, attached to the facing sides. */
export function edgeGeometry(a: Pos, b: Pos) {
  let x1: number, y1: number, x2: number, y2: number, c1x: number, c1y: number, c2x: number, c2y: number
  if (b.x > a.x + NODE_W + 20 || b.x + NODE_W + 20 < a.x) {
    const right = b.x > a.x
    x1 = right ? a.x + NODE_W : a.x
    x2 = right ? b.x : b.x + NODE_W
    y1 = a.y + NODE_H / 2
    y2 = b.y + NODE_H / 2
    const k = Math.max(60, Math.abs(x2 - x1) / 2) * (right ? 1 : -1)
    c1x = x1 + k; c1y = y1; c2x = x2 - k; c2y = y2
  } else {
    const down = b.y > a.y
    x1 = a.x + NODE_W / 2
    x2 = b.x + NODE_W / 2
    y1 = down ? a.y + NODE_H : a.y
    y2 = down ? b.y : b.y + NODE_H
    const k = Math.max(50, Math.abs(y2 - y1) / 2) * (down ? 1 : -1)
    c1x = x1; c1y = y1 + k; c2x = x2; c2y = y2 - k
  }
  return {
    d: `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`,
    mid: { x: (x1 + 3 * c1x + 3 * c2x + x2) / 8, y: (y1 + 3 * c1y + 3 * c2y + y2) / 8 },
  }
}
