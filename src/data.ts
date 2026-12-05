import type { ClusterTheme, MasteryStatus, MaterialKind, NodeComment, SubCanvasItem, SubStage } from './types'
import { LIMITS } from './shared/ops'

/**
 * The canvas is effectively borderless. It spans a huge positive region — the
 * whole range the C-1 contract allows on the positive side (`LIMITS.world.maxX/Y`,
 * 20000×20000) instead of a tight 3200×2200 box — and the grid is drawn across
 * the viewport and pans forever, so you never reach a visible edge in normal use.
 * Coordinates stay non-negative so the `.world` element, the edges layer and the
 * drag clamp share one simple origin at (0, 0). Single source of truth.
 */
export const WORLD = {
  w: LIMITS.world.maxX,
  h: LIMITS.world.maxY,
  minX: 0,
  minY: 0,
  maxX: LIMITS.world.maxX,
  maxY: LIMITS.world.maxY,
}


/** Private demo progress for the local board (mastery is per user, never on the board). */
export const demoProgress: Record<string, MasteryStatus> = {
  "n1": "mastered",
  "n2": "learning",
  "n3": "review"
}

/** Demo team layer. Read-only until a team progress endpoint exists. */
export const demoTeamProgress: Record<string, MasteryStatus> = {
  "n1": "learning",
  "n2": "mastered",
  "n3": "learning",
  "n4": "mastered"
}

/** Demo discussion. Comments aren't board content; they get their own API later (A2.3). */
export const demoComments: Record<string, NodeComment[]> = {
  "n1": [
    {
      "author": "Rina",
      "text": "BPE is sub-word tokenization, right?"
    }
  ]
}

const TEMPLATES: Record<MaterialKind, string[]> = {
  ppt: ['Overview', 'Key idea', 'Worked example', 'How it connects', 'Common pitfalls', 'Summary'],
  photo: ['Concept map', 'Process diagram', 'Architecture sketch', 'Before & after', 'Annotated example', 'Cheat sheet'],
  notes: ['Definition', 'Key points', 'Rules & formulas', 'Examples', 'Review questions', 'Summary'],
}
const KIND_WORD: Record<MaterialKind, string> = { ppt: 'Slide', photo: 'Diagram', notes: 'Note' }
const STAGES: SubStage[] = ['Input', 'Core Concept', 'Output']
const THEMES: ClusterTheme[] = ['emerald', 'indigo', 'amber', 'teal']

/** A lightweight placeholder page image (data URL) so slides/diagrams show a page in the demo.
 *  Real page renders replace this via the file API (U16); the UI uses imageUrl either way. */
/** Escape text for safe inclusion in SVG markup. */
function svgEscape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** Greedy word-wrap to at most `maxLines` lines of ~`perLine` chars; last line gets an ellipsis if clipped. */
function wrapText(text: string, perLine: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    if ((line + ' ' + w).trim().length > perLine) {
      if (line) lines.push(line)
      line = w
      if (lines.length === maxLines) break
    } else {
      line = (line + ' ' + w).trim()
    }
  }
  if (line && lines.length < maxLines) lines.push(line)
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/.{1}$/, '…')
  }
  return lines
}

/** An interim page image showing the slide's real title and text, laid out like a page.
 *  Swapped for a true page screenshot via the file API (handoff #186); the UI uses imageUrl either way. */
function placeholderPage(kind: MaterialKind, label: string, accent: string, title: string, body: string): { url: string; aspect: number } | null {
  if (kind === 'notes') return null // notes stay text cards
  const aspect = kind === 'ppt' ? 16 / 9 : 4 / 3 // slides are wide, diagrams ~4:3
  const w = 320
  const hgt = Math.round(w / aspect)
  const titleLines = wrapText(title, 34, 2)
  const bodyLines = wrapText(body, 46, kind === 'ppt' ? 3 : 5)
  const titleSvg = titleLines
    .map((ln, i) => `<text x="22" y="${40 + i * 22}" font-family="system-ui,Arial" font-size="16" font-weight="700" fill="#1f2937">${svgEscape(ln)}</text>`)
    .join('')
  const bodyStartY = 40 + titleLines.length * 22 + 14
  const bodySvg = bodyLines
    .map((ln, i) => `<text x="22" y="${bodyStartY + i * 16}" font-family="system-ui,Arial" font-size="11" fill="#475569">${svgEscape(ln)}</text>`)
    .join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}">`
    + `<rect width="100%" height="100%" fill="#ffffff"/>`
    + `<rect width="100%" height="8" fill="${accent}"/>`
    + titleSvg
    + bodySvg
    + `<text x="22" y="${hgt - 14}" font-family="system-ui,Arial" font-size="10" fill="${accent}">${svgEscape(label)}</text>`
    + `</svg>`
  // NOTE: `data:image/svg+xml,` (no `;utf8`) is the form that pairs with encodeURIComponent and
  // renders everywhere; `;utf8,` + percent-encoding fails to render in Safari/WebKit.
  return { url: `data:image/svg+xml,${encodeURIComponent(svg)}`, aspect }
}

const ACCENT_HEX: Record<ClusterTheme, string> = { emerald: '#059669', amber: '#d97706', indigo: '#4f46e5', teal: '#0d9488' }

/** Deterministic material for one node. Each node gets its own set of cards. */
export function buildSubItems(node: { id: string; title: string; takeaway: string }, kind: MaterialKind): SubCanvasItem[] {
  const h = hash(node.id + kind)
  const count = 4 + (h % 3)
  return Array.from({ length: count }, (_, i) => {
    const template = TEMPLATES[kind][i]
    const stage = STAGES[Math.min(2, Math.floor((i * 3) / count))]
    const accent = THEMES[(h + i) % THEMES.length]
    const title = `${template}: ${node.title}`
    const desc = i === 0 ? node.takeaway : `${template} for ${node.title}, ${stage.toLowerCase()} stage.`
    const page = placeholderPage(kind, `${KIND_WORD[kind]} ${i + 1}`, ACCENT_HEX[accent], title, desc)
    return {
      id: `${node.id}-${kind}-${i}`,
      order: i,
      stage,
      badge: `${KIND_WORD[kind]} ${i + 1} • ${template}`,
      title,
      desc,
      accent,
      x: 0,
      y: 0,
      sourceNodeId: node.id,
      sourceTitle: node.title,
      ...(kind !== 'notes' ? { fileName: `${node.title}.${kind === 'ppt' ? 'pptx' : 'pdf'}`, page: i + 1 } : {}),
      ...(page ? { imageUrl: page.url, aspect: page.aspect, isPlaceholder: true } : {}),
    }
  })
}

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}
