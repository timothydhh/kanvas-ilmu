import { describe, expect, it } from 'vitest'
import { sampleBoard } from '../../../src/shared/fixtures/sampleBoard'
import type { BoardSnapshot } from '../../../src/shared/types'
import { renderThumbnailSvg, THEME_COLOUR } from './render'

const count = (svg: string, tag: string) => (svg.match(new RegExp(`<${tag}\\b`, 'g')) ?? []).length
// Attribute names must start after a space, or `viewBox="…"` would match as `x`.
const numbers = (svg: string) => [...svg.matchAll(/ (?:x|y|x1|y1|x2|y2|cx|cy|r|width|height)="([^"]+)"/g)].map((m) => Number(m[1]))

describe('renderThumbnailSvg', () => {
  it('is 400×240 with a transparent background', () => {
    const svg = renderThumbnailSvg(sampleBoard)
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240">')).toBe(true)
    expect(svg.endsWith('</svg>')).toBe(true)
    // Only boxes are rects; nothing paints the whole canvas.
    expect(count(svg, 'rect')).toBe(sampleBoard.clusters.length)
    expect(svg).not.toMatch(/<rect x="0" y="0" width="400" height="240"/)
  })

  it('draws one box per cluster in its theme colour, one dot per node, one line per edge', () => {
    const svg = renderThumbnailSvg(sampleBoard)
    expect(count(svg, 'circle')).toBe(sampleBoard.nodes.length)
    expect(count(svg, 'line')).toBe(sampleBoard.edges.length)
    for (const c of sampleBoard.clusters) expect(svg).toContain(`fill="${THEME_COLOUR[c.theme]}" fill-opacity="0.16"`)
  })

  it('fits everything inside the canvas with finite numbers', () => {
    const svg = renderThumbnailSvg(sampleBoard)
    for (const n of numbers(svg)) {
      expect(Number.isFinite(n)).toBe(true)
      expect(n).toBeGreaterThanOrEqual(0)
      expect(n).toBeLessThanOrEqual(400)
    }
  })

  it('handles an empty board, a single node, and edges to missing nodes', () => {
    expect(renderThumbnailSvg({ clusters: [], nodes: [], edges: [] })).toBe('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240"></svg>')
    const one: BoardSnapshot = { clusters: [], nodes: [{ id: 'a', clusterId: null, kind: 'concept', title: 'A', x: 5, y: 5 }], edges: [{ id: 'e', from: 'a', to: 'gone', label: 'used in' }] }
    const svg = renderThumbnailSvg(one)
    expect(count(svg, 'circle')).toBe(1)
    expect(count(svg, 'line')).toBe(0)
    expect(numbers(svg).every(Number.isFinite)).toBe(true)
  })

  it('is deterministic and needs no escaping (no user text in the output)', () => {
    const noisy: BoardSnapshot = { ...sampleBoard, nodes: sampleBoard.nodes.map((n) => ({ ...n, title: '<script>alert(1)</script>' })) }
    const svg = renderThumbnailSvg(noisy)
    expect(svg).toBe(renderThumbnailSvg(noisy))
    expect(svg).not.toContain('script')
  })
})
