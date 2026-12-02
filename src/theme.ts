import type { ClusterTheme, MasteryStatus, MaterialKind } from './types'

export const NODE_W = 210
/** Anchor height used for edge endpoints (matches .node min-height). */
export const NODE_H = 92

export const STATUS_ORDER: MasteryStatus[] = ['new', 'learning', 'mastered', 'review']

export const STATUS_COLOR: Record<MasteryStatus, string> = {
  new: '#94a3b8',
  learning: '#fbbf24',
  mastered: '#34d399',
  review: '#fb7185',
}

export const STATUS_LABEL: Record<MasteryStatus, string> = {
  new: 'Not started',
  learning: 'Learning',
  mastered: 'Mastered',
  review: 'Needs review',
}

export const THEME_COLOR: Record<ClusterTheme, string> = {
  emerald: '#34d399',
  amber: '#fbbf24',
  indigo: '#818cf8',
  teal: '#2dd4bf',
}

export const KIND_LABEL: Record<MaterialKind, string> = {
  ppt: 'Slide deck',
  photo: 'Diagrams & photos',
  notes: 'Notes',
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
