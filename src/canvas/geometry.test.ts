import { describe, expect, it } from 'vitest'
import { NODE_H, NODE_W } from '../theme'
import { edgeGeometry } from './geometry'

const card = (x: number, y: number) => ({ x, y, w: NODE_W, h: NODE_H })
/** Points along an SVG cubic path "M x y C a b, c d, e f". */
function samples(d: string): [number, number][] {
  const n = d.match(/-?\d+(\.\d+)?/g)!.map(Number)
  const [x1, y1, c1x, c1y, c2x, c2y, x2, y2] = n
  const out: [number, number][] = []
  for (let i = 1; i < 20; i++) {
    const t = i / 20, u = 1 - t
    out.push([u ** 3 * x1 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t ** 3 * x2, u ** 3 * y1 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t ** 3 * y2])
  }
  return out
}
const hits = (d: string, r: { x: number; y: number; w: number; h: number }) => samples(d).some(([x, y]) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h)

describe('edgeGeometry', () => {
  it('joins facing sides when nothing is in the way, as before', () => {
    const a = card(0, 0), b = card(400, 0)
    expect(edgeGeometry(a, b, { nodes: [a, b] }).d).toBe(edgeGeometry(a, b).d)
    expect(edgeGeometry(a, b).d.startsWith(`M ${NODE_W} ${NODE_H / 2}`)).toBe(true)
  })

  it('goes around a card that sits between the two ends instead of under it', () => {
    const a = card(0, 0), middle = card(0, 220), b = card(0, 440)
    expect(hits(edgeGeometry(a, b).d, middle)).toBe(true)
    const routed = edgeGeometry(a, b, { nodes: [a, middle, b] }).d
    expect(hits(routed, middle)).toBe(false)
  })

  it('uses a resized card\'s own size for its anchors', () => {
    const a = { x: 0, y: 0, w: 400, h: 200 }, b = card(800, 0)
    expect(edgeGeometry(a, b).d.startsWith('M 400 100')).toBe(true)
  })
})
