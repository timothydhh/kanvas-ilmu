/**
 * Project thumbnails (Track B, B1.7): a board drawn as a small SVG for the dashboard card.
 * - 400×240 (2× the card's 200×120, same 5:3, promised in #39), so `object-fit: cover` shows all of it.
 * - Transparent background and mid-tone colours that read on both the light and dark card (#45).
 * - Same geometry as the dashboard's own fallback (`thumbnail()` in src/dashboard/model.ts):
 *   nodes are 210×92, boxes keep their size, the whole board is scaled to fit with padding.
 * Pure: no I/O. Storing it and setting `Project.thumbnailUrl` happens in the thumbnail job.
 */
import type { BoardSnapshot, ClusterTheme } from '../../../src/shared/types'

const NODE_W = 210
const NODE_H = 92

/** Mid-tone accents: readable on white and on the dark surface. */
export const THEME_COLOUR: Record<ClusterTheme, string> = {
  emerald: '#10b981',
  amber: '#f59e0b',
  indigo: '#6366f1',
  teal: '#14b8a6',
}
const NEUTRAL = '#94a3b8'

export interface ThumbnailOptions {
  width?: number
  height?: number
  pad?: number
}

const r1 = (n: number) => Math.round(n * 10) / 10

export function renderThumbnailSvg(board: BoardSnapshot, opts: ThumbnailOptions = {}): string {
  const width = opts.width ?? 400
  const height = opts.height ?? 240
  const pad = opts.pad ?? 16
  const open = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`

  const xs: number[] = []
  const ys: number[] = []
  for (const c of board.clusters) xs.push(c.x, c.x + c.w), ys.push(c.y, c.y + c.h)
  for (const n of board.nodes) xs.push(n.x, n.x + NODE_W), ys.push(n.y, n.y + NODE_H)
  if (!xs.length) return `${open}</svg>`

  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
  const s = Math.min((width - pad * 2) / Math.max(1, maxX - minX), (height - pad * 2) / Math.max(1, maxY - minY))
  const ox = (width - (maxX - minX) * s) / 2 - minX * s
  const oy = (height - (maxY - minY) * s) / 2 - minY * s
  const X = (x: number) => r1(x * s + ox)
  const Y = (y: number) => r1(y * s + oy)

  const centre = new Map(board.nodes.map((n) => [n.id, { x: X(n.x + NODE_W / 2), y: Y(n.y + NODE_H / 2) }]))
  const colourOf = (theme: string) => THEME_COLOUR[theme as ClusterTheme] ?? NEUTRAL
  const nodeColour = new Map(
    board.nodes.map((n) => [n.id, colourOf(board.clusters.find((c) => c.id === n.clusterId)?.theme ?? '')]),
  )
  const radius = r1(Math.max(2, Math.min(6, NODE_H * s * 0.35)))

  const boxes = board.clusters.map((c) => {
    const col = colourOf(c.theme)
    return `<rect x="${X(c.x)}" y="${Y(c.y)}" width="${r1(c.w * s)}" height="${r1(c.h * s)}" rx="${r1(Math.min(12, 24 * s + 2))}" fill="${col}" fill-opacity="0.16" stroke="${col}" stroke-opacity="0.55" stroke-width="1"/>`
  })
  const edges = board.edges.flatMap((e) => {
    const a = centre.get(e.from)
    const b = centre.get(e.to)
    return a && b ? [`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${NEUTRAL}" stroke-opacity="0.5" stroke-width="1"/>`] : []
  })
  const dots = board.nodes.map((n) => {
    const p = centre.get(n.id)!
    return `<circle cx="${p.x}" cy="${p.y}" r="${radius}" fill="${nodeColour.get(n.id)}"/>`
  })

  return `${open}<g>${boxes.join('')}</g><g>${edges.join('')}</g><g>${dots.join('')}</g></svg>`
}
