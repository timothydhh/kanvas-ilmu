/**
 * Starter boards for "New project" (D6). A template is a list of C-1 ops, so
 * it goes through the same `submitOps` path as any edit. Titles come from i18n.
 */
import type { StringKey } from '../i18n'
import { OP_SCHEMA_VERSION, type Op, type OpBatch } from '../shared/ops'
import { isApiError, type KanvasApi, type ProjectType } from '../shared/api'
import type { ClusterTheme, Id, NodeFields, NodeKind } from '../shared/types'

type Translate = (key: StringKey) => string

interface BoxSpec {
  name: StringKey
  theme: ClusterTheme
  nodes: { id: string; title: StringKey; kind?: NodeKind; fields?: NodeFields }[]
}

export interface TemplateDef {
  id: string
  type: ProjectType
  label: StringKey
  boxes: BoxSpec[]
  /** Edges between node spec ids: [from, to]. All are ordering edges ("prerequisite of"). */
  links: [string, string][]
}

export const BLANK = 'blank'

export const TEMPLATES: TemplateDef[] = [
  {
    id: 'study-guide',
    type: 'study',
    label: 'template.studyGuide',
    boxes: [
      { name: 'template.studyGuide.big', theme: 'emerald', nodes: [{ id: 'idea', title: 'template.studyGuide.idea' }, { id: 'why', title: 'template.studyGuide.why' }] },
      { name: 'template.studyGuide.details', theme: 'indigo', nodes: [{ id: 'terms', title: 'template.studyGuide.terms' }, { id: 'examples', title: 'template.studyGuide.examples' }] },
      { name: 'template.studyGuide.review', theme: 'amber', nodes: [{ id: 'questions', title: 'template.studyGuide.questions' }, { id: 'weak', title: 'template.studyGuide.weak' }] },
    ],
    links: [['idea', 'terms'], ['terms', 'questions']],
  },
  {
    id: 'sprint',
    type: 'project',
    label: 'template.sprint',
    boxes: [
      { name: 'template.sprint.plan', theme: 'teal', nodes: [{ id: 'scope', title: 'template.sprint.scope', kind: 'task', fields: { taskStatus: 'todo' } }] },
      { name: 'template.sprint.build', theme: 'indigo', nodes: [{ id: 'build', title: 'template.sprint.first', kind: 'task', fields: { taskStatus: 'todo' } }, { id: 'test', title: 'template.sprint.test', kind: 'task', fields: { taskStatus: 'todo' } }] },
      { name: 'template.sprint.launch', theme: 'amber', nodes: [{ id: 'ship', title: 'template.sprint.ship', kind: 'milestone', fields: { taskStatus: 'todo' } }] },
    ],
    links: [['scope', 'build'], ['build', 'test'], ['test', 'ship']],
  },
]

export const templatesFor = (type: ProjectType) => TEMPLATES.filter((tpl) => tpl.type === type)

const BOX_W = 440
const BOX_GAP = 80
const NODE_STEP = 130

/** The ops that build a template on an empty board. */
export function templateOps(tpl: TemplateDef, newId: (prefix: string) => Id, t: Translate): Op[] {
  const ops: Op[] = []
  const nodeIds = new Map<string, Id>()
  tpl.boxes.forEach((box, bi) => {
    const x = bi * (BOX_W + BOX_GAP)
    const clusterId = newId('c')
    ops.push({ op: 'add_cluster', id: clusterId, name: t(box.name), theme: box.theme, x, y: 0, w: BOX_W, h: 110 + box.nodes.length * NODE_STEP })
    box.nodes.forEach((n, ni) => {
      const id = newId('n')
      nodeIds.set(n.id, id)
      ops.push({
        op: 'add_node', id, clusterId, kind: n.kind ?? 'concept', title: t(n.title), x: x + 100, y: 80 + ni * NODE_STEP,
        ...(n.fields ? { fields: n.fields } : {}),
      })
    })
  })
  for (const [from, to] of tpl.links) {
    ops.push({ op: 'add_edge', id: newId('e'), from: nodeIds.get(from)!, to: nodeIds.get(to)!, label: 'prerequisite of' })
  }
  return ops
}

/** A ready-to-submit batch for a freshly created (empty, version 0) board. */
export function templateBatch(tpl: TemplateDef, boardId: Id, userId: Id, newId: (prefix: string) => Id, t: Translate): OpBatch {
  return {
    batchId: newId('batch'), schemaVersion: OP_SCHEMA_VERSION, boardId, author: { type: 'user', id: userId },
    ops: templateOps(tpl, newId, t), state: 'applied', baseVersion: 0, createdAt: new Date().toISOString(),
  }
}

/**
 * Save a template's batch, retrying once if the failure is retryable (e.g. a blip while offline). Safe to retry:
 * it is the same batch with the same `batchId`, and `submitOps` is idempotent by it. Returns whether it was saved.
 * The caller opens the board either way, so a failed template leaves an empty board, never a stuck dialog.
 */
export async function applyTemplate(api: KanvasApi, batch: OpBatch, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await api.boards.submitOps(batch)
      return true
    } catch (e) {
      if (!(isApiError(e) && e.retryable)) return false
      if (attempt === 0) await wait(400)
    }
  }
  return false
}
