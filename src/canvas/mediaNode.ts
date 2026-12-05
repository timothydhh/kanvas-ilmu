/**
 * Manual media nodes — image / PDF-page / PPTX-page / link placeholders you
 * create WITHOUT any AI. They reuse the shared `file` and `link` node kinds
 * (already in the C-1 contract): the node's free-form `type` field names which
 * placeholder to draw ("Image", "PDF", "PPTX", "Link"), so nothing here touches
 * a shared contract. When a real file is attached later (U16), `fields.fileId`
 * and the rendered page image take over; until then we draw a blank page frame
 * so the node reads as "a slide/page goes here".
 *
 * Pure module (no React, no DOM): the SVG is built as a string so it is unit
 * testable and safe to import on either side.
 */
import type { NodeKind } from '../shared/types'

export type MediaKind = 'image' | 'pdf' | 'pptx' | 'link'

/** Everything the UI needs to offer "add a media node" and to draw its placeholder. */
export interface MediaMeta {
  /** The shared node kind this media node is stored as. */
  kind: NodeKind
  /** The node `type` label, which is how we recognise the media kind later. */
  type: string
  /** Menu / button label. */
  label: string
  /** Page aspect ratio (width / height) for the placeholder frame. */
  aspect: number
  icon: string
}

const META: Record<MediaKind, MediaMeta> = {
  image: { kind: 'file', type: 'Image', label: 'Image', aspect: 4 / 3, icon: '🖼️' },
  pdf: { kind: 'file', type: 'PDF', label: 'PDF page', aspect: 1 / Math.SQRT2, icon: '📄' }, // A4 portrait ≈ 1:1.414
  pptx: { kind: 'file', type: 'PPTX', label: 'Slide', aspect: 16 / 9, icon: '🖥️' },
  link: { kind: 'link', type: 'Link', label: 'Link', aspect: 16 / 9, icon: '🔗' },
}

export const MEDIA_KINDS: MediaKind[] = ['image', 'pdf', 'pptx', 'link']

export const mediaMeta = (m: MediaKind): MediaMeta => META[m]

/**
 * The media kind of an existing node, or null when it is not a media node.
 * Matches on `type` first (what the creators set), falling back to the node kind
 * so an older `file`/`link` node still reads as media.
 */
export function mediaKindOf(node: { kind: NodeKind; type?: string }): MediaKind | null {
  const t = (node.type ?? '').trim().toLowerCase()
  if (t === 'image') return 'image'
  if (t === 'pdf') return 'pdf'
  if (t === 'pptx' || t === 'slide') return 'pptx'
  if (t === 'link') return 'link'
  if (node.kind === 'link') return 'link'
  if (node.kind === 'file') return 'pdf' // a bare file node: show a page frame
  return null
}

/**
 * A blank placeholder "page" as an SVG data URL, sized to the media aspect.
 * `label` is drawn small in a corner (e.g. "PDF page"). Pure string output so
 * tests can assert on it without a DOM.
 */
export function placeholderPageUrl(media: MediaKind, label: string, accent = '#4f46e5'): { url: string; aspect: number } {
  const aspect = META[media].aspect
  const w = 320
  const hgt = Math.max(1, Math.round(w / aspect))
  const inner =
    media === 'image'
      ? // a framed "photo": diagonal + sun, so it reads as an image, not a text page
        `<rect x="18" y="18" width="${w - 36}" height="${hgt - 36}" rx="6" fill="#eef2ff" stroke="#c7d2fe"/>`
        + `<circle cx="${w - 70}" cy="56" r="16" fill="#fcd34d"/>`
        + `<path d="M24 ${hgt - 40} L${w * 0.42} ${hgt * 0.55} L${w * 0.6} ${hgt - 70} L${w - 40} ${hgt - 40} Z" fill="#a5b4fc"/>`
      : media === 'link'
        ? `<rect x="18" y="18" width="${w - 36}" height="${hgt - 36}" rx="6" fill="#f8fafc" stroke="#cbd5e1"/>`
          + `<rect x="34" y="40" width="${w - 68}" height="12" rx="6" fill="#dbeafe"/>`
          + `<text x="40" y="${hgt / 2 + 8}" font-family="system-ui" font-size="22" fill="${accent}">🔗</text>`
        : // pdf / pptx: a blank page with a title bar and faint text lines
          `<rect x="14" y="14" width="${w - 28}" height="${hgt - 28}" rx="4" fill="#ffffff" stroke="#e2e8f0"/>`
          + `<rect x="14" y="14" width="${w - 28}" height="8" fill="${accent}"/>`
          + `<rect x="30" y="38" width="${w - 150}" height="16" rx="4" fill="#1f2937"/>`
          + `<rect x="30" y="66" width="${w - 60}" height="8" rx="3" fill="#e2e8f0"/>`
          + `<rect x="30" y="82" width="${w - 90}" height="8" rx="3" fill="#e2e8f0"/>`
          + `<rect x="30" y="98" width="${w - 70}" height="8" rx="3" fill="#e2e8f0"/>`
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}">`
    + `<rect width="100%" height="100%" fill="#f1f5f9"/>`
    + inner
    + `<text x="16" y="${hgt - 12}" font-family="system-ui" font-size="11" fill="${accent}">${escapeXml(label)}</text>`
    + `</svg>`
  // `data:image/svg+xml,` (no `;utf8`) pairs with encodeURIComponent and renders in Safari too.
  return { url: `data:image/svg+xml,${encodeURIComponent(svg)}`, aspect }
}

function escapeXml(s: string): string {
  return s.replace(/[<>&]/g, (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;'))
}
