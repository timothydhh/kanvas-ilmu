import type { ClusterTheme, MasteryStatus, MaterialKind, NodeComment, SubCanvasItem, SubStage } from './types'

export const WORLD = { w: 3200, h: 2200 }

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

/** Deterministic material for one node. Each node gets its own set of cards. */
export function buildSubItems(node: { id: string; title: string; takeaway: string }, kind: MaterialKind): SubCanvasItem[] {
  const h = hash(node.id + kind)
  const count = 4 + (h % 3)
  return Array.from({ length: count }, (_, i) => {
    const template = TEMPLATES[kind][i]
    const stage = STAGES[Math.min(2, Math.floor((i * 3) / count))]
    return {
      id: `${node.id}-${kind}-${i}`,
      order: i,
      stage,
      badge: `${KIND_WORD[kind]} ${i + 1} • ${template}`,
      title: `${template}: ${node.title}`,
      desc: i === 0 ? node.takeaway : `${template} for ${node.title}, ${stage.toLowerCase()} stage.`,
      accent: THEMES[(h + i) % THEMES.length],
      x: 0,
      y: 0,
      sourceNodeId: node.id,
      sourceTitle: node.title,
    }
  })
}

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}
