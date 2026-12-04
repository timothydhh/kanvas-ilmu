/**
 * A3.1 (PM1, PM2): per-kind node fields in the brief.
 *
 * The node's `kind` decides which fields show:
 *  - task / milestone: status, priority, start + due dates, assignees, checklist
 *  - file: the attached file id (read-only here; set on import)
 *  - link: a URL
 *  - concept / note: nothing extra
 *
 * Edits are emitted as a shallow FieldsPatch; the parent turns them into one
 * `update_node` op. `null` in a patch removes the field (ops.ts merges one level
 * deep). Read-only for viewers (`canEdit === false`).
 */
import { useState } from 'react'
import './node-fields.css'
import type { FieldsPatch } from '../shared/ops'
import type {
  ChecklistItem,
  NodeFields,
  NodeKind,
  TaskPriority,
  TaskStatus,
} from '../shared/types'

export const TASK_STATUS_ORDER: TaskStatus[] = ['todo', 'in_progress', 'blocked', 'done']
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  blocked: 'Blocked',
  done: 'Done',
}
export const PRIORITY_ORDER: TaskPriority[] = ['low', 'medium', 'high']
export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
}

/** Kinds that carry the task-tracking field set. */
export const TASK_KINDS: NodeKind[] = ['task', 'milestone']

/** Which field groups a kind shows. Drives both the UI and tests (PM1). */
export function fieldsForKind(kind: NodeKind): ('task' | 'file' | 'link')[] {
  if (kind === 'task' || kind === 'milestone') return ['task']
  if (kind === 'file') return ['file']
  if (kind === 'link') return ['link']
  return []
}

/** Click a status/priority pill: selecting the active one clears it (null removes the field). */
export function togglePick<T>(current: T | undefined, pick: T): T | null {
  return current === pick ? null : pick
}

/** Add a checklist item; returns the next list. */
export function addChecklistItem(list: ChecklistItem[], text: string, id: string): ChecklistItem[] {
  const t = text.trim()
  if (!t) return list
  return [...list, { id, text: t, done: false }]
}

/** Toggle one checklist item's done flag. */
export function toggleChecklistItem(list: ChecklistItem[], id: string): ChecklistItem[] {
  return list.map((c) => (c.id === id ? { ...c, done: !c.done } : c))
}

/** A fields patch for a checklist edit: `null` when the list is now empty so the field is removed. */
export function checklistPatch(list: ChecklistItem[]): FieldsPatch {
  return { checklist: list.length ? list : null }
}

/** Add a unique assignee; returns null when it's blank or already present (no change). */
export function addAssignee(current: string[], person: string): string[] | null {
  const p = person.trim()
  if (!p || current.includes(p)) return null
  return [...current, p]
}

interface Props {
  kind: NodeKind
  fields?: NodeFields
  canEdit: boolean
  /** Apply a shallow fields patch (one `update_node`). */
  onPatch: (patch: FieldsPatch) => void
}

const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `c-${Math.random().toString(36).slice(2)}`)

export function NodeFieldsEditor({ kind, fields, canEdit, onPatch }: Props) {
  const [assigneeDraft, setAssigneeDraft] = useState('')
  const [itemDraft, setItemDraft] = useState('')

  if (kind === 'concept' || kind === 'note') return null

  if (kind === 'file') {
    if (!fields?.fileId) return null
    return (
      <section className="node-fields">
        <h4>File</h4>
        <p className="muted small">Attached file: {fields.fileId}</p>
      </section>
    )
  }

  if (kind === 'link') {
    const url = fields?.url ?? ''
    return (
      <section className="node-fields">
        <h4>Link</h4>
        {canEdit ? (
          <input
            className="field-input"
            type="url"
            value={url}
            placeholder="https://…"
            onChange={(e) => onPatch({ url: e.target.value.trim() || null })}
          />
        ) : url ? (
          <a href={url} target="_blank" rel="noreferrer noopener">{url}</a>
        ) : (
          <p className="muted small">No link set.</p>
        )}
      </section>
    )
  }

  // task / milestone
  const status = fields?.taskStatus
  const priority = fields?.priority
  const checklist: ChecklistItem[] = fields?.checklist ?? []
  const assignees = fields?.assignees ?? []
  const doneCount = checklist.filter((c) => c.done).length

  const setChecklist = (next: ChecklistItem[]) => onPatch(checklistPatch(next))

  return (
    <section className="node-fields">
      <h4>{kind === 'milestone' ? 'Milestone' : 'Task'}</h4>

      <div className="field-row">
        <span className="field-label">Status</span>
        <div className="pill-row" role="group" aria-label="Task status">
          {TASK_STATUS_ORDER.map((s) => (
            <button
              key={s}
              type="button"
              disabled={!canEdit}
              className={`pill status-${s} ${status === s ? 'is-active' : ''}`}
              aria-pressed={status === s}
              onClick={() => onPatch({ taskStatus: togglePick(status, s) })}
            >
              {TASK_STATUS_LABEL[s]}
            </button>
          ))}
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">Priority</span>
        <div className="pill-row" role="group" aria-label="Priority">
          {PRIORITY_ORDER.map((p) => (
            <button
              key={p}
              type="button"
              disabled={!canEdit}
              className={`pill prio-${p} ${priority === p ? 'is-active' : ''}`}
              aria-pressed={priority === p}
              onClick={() => onPatch({ priority: togglePick(priority, p) })}
            >
              {PRIORITY_LABEL[p]}
            </button>
          ))}
        </div>
      </div>

      <div className="field-row">
        <label className="field-label" htmlFor="field-start">Start</label>
        <input
          id="field-start"
          className="field-input"
          type="date"
          disabled={!canEdit}
          value={fields?.startDate ?? ''}
          onChange={(e) => onPatch({ startDate: e.target.value || null })}
        />
      </div>
      <div className="field-row">
        <label className="field-label" htmlFor="field-due">Due</label>
        <input
          id="field-due"
          className="field-input"
          type="date"
          disabled={!canEdit}
          value={fields?.dueDate ?? ''}
          onChange={(e) => onPatch({ dueDate: e.target.value || null })}
        />
      </div>

      <div className="field-row">
        <span className="field-label">Assignees</span>
        <div className="assignees">
          {assignees.map((a) => (
            <span key={a} className="tag">
              {a}
              {canEdit && (
                <button
                  type="button"
                  aria-label={`Remove ${a}`}
                  onClick={() => { const next = assignees.filter((x) => x !== a); onPatch({ assignees: next.length ? next : null }) }}
                >
                  ✕
                </button>
              )}
            </span>
          ))}
          {canEdit && (
            <form
              className="inline-add"
              onSubmit={(e) => {
                e.preventDefault()
                const next = addAssignee(assignees, assigneeDraft)
                if (!next) return
                onPatch({ assignees: next })
                setAssigneeDraft('')
              }}
            >
              <input value={assigneeDraft} onChange={(e) => setAssigneeDraft(e.target.value)} placeholder="Add person…" />
            </form>
          )}
        </div>
      </div>

      <div className="field-row field-checklist">
        <span className="field-label">Checklist {checklist.length > 0 && <span className="muted">· {doneCount}/{checklist.length}</span>}</span>
        <ul className="checklist">
          {checklist.map((item) => (
            <li key={item.id}>
              <label>
                <input
                  type="checkbox"
                  checked={item.done}
                  disabled={!canEdit}
                  onChange={() => setChecklist(toggleChecklistItem(checklist, item.id))}
                />
                <span className={item.done ? 'is-done' : ''}>{item.text}</span>
              </label>
              {canEdit && (
                <button type="button" aria-label={`Remove ${item.text}`} onClick={() => setChecklist(checklist.filter((c) => c.id !== item.id))}>✕</button>
              )}
            </li>
          ))}
        </ul>
        {canEdit && (
          <form
            className="inline-add"
            onSubmit={(e) => {
              e.preventDefault()
              const next = addChecklistItem(checklist, itemDraft, newId())
              if (next === checklist) return
              setChecklist(next)
              setItemDraft('')
            }}
          >
            <input value={itemDraft} onChange={(e) => setItemDraft(e.target.value)} placeholder="Add checklist item…" />
          </form>
        )}
      </div>
    </section>
  )
}
