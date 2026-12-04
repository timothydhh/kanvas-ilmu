/**
 * A3.3 (PM4): kanban board view. Columns by task status, cards grouped by box.
 * Reads KanbanColumn[] from groupKanban; edits go back through onSetStatus,
 * which the board turns into one update_node op.
 */
import { KANBAN_STATUSES, type KanbanColumn } from './boardViews'
import { TASK_STATUS_LABEL, PRIORITY_LABEL } from './NodeFieldsEditor'
import type { TaskStatus } from '../shared/types'
import './board-views.css'

interface Props {
  columns: KanbanColumn[]
  canEdit: boolean
  blockedIds: ReadonlySet<string>
  onOpen: (id: string) => void
  onSetStatus: (id: string, status: TaskStatus) => void
}

export function BoardKanban({ columns, canEdit, blockedIds, onOpen, onSetStatus }: Props) {
  return (
    <div className="kanban" role="group" aria-label="Board by status">
      {columns.map((col) => (
        <section key={col.status} className="kanban-col" aria-label={TASK_STATUS_LABEL[col.status]}>
          <header className="kanban-col-head">
            <span className={`kanban-col-title status-${col.status}`}>{TASK_STATUS_LABEL[col.status]}</span>
            <span className="kanban-col-count">{col.count}</span>
          </header>
          {col.groups.map((group) => (
            <div key={group.clusterId || 'loose'} className="kanban-group">
              <div className="kanban-group-name">{group.clusterName}</div>
              {group.cards.map((n) => (
                <article
                  key={n.id}
                  className="kanban-card"
                  tabIndex={0}
                  onClick={() => onOpen(n.id)}
                  onKeyDown={(e) => {
                    // Only the card itself opens the brief; keys on the status control stay with it.
                    if (e.target !== e.currentTarget) return
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onOpen(n.id)
                    }
                  }}
                >
                  <div className="kanban-card-title">{n.title}</div>
                  <div className="kanban-card-meta">
                    {n.type && <span className="kanban-card-type">{n.type}</span>}
                    {n.fields?.priority && <span className={`kanban-prio prio-${n.fields.priority}`}>{PRIORITY_LABEL[n.fields.priority]}</span>}
                    {n.fields?.dueDate && <span className="kanban-due">📅 {n.fields.dueDate}</span>}
                    {blockedIds.has(n.id) && <span className="kanban-blocked">⛔ Blocked</span>}
                  </div>
                  {canEdit && (
                    <label className="kanban-move" onClick={(e) => e.stopPropagation()}>
                      <span className="sr-only">Move {n.title} to</span>
                      <select
                        value={n.fields?.taskStatus ?? 'todo'}
                        onChange={(e) => onSetStatus(n.id, e.target.value as TaskStatus)}
                      >
                        {KANBAN_STATUSES.map((s) => (
                          <option key={s} value={s}>{TASK_STATUS_LABEL[s]}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </article>
              ))}
            </div>
          ))}
          {col.count === 0 && <p className="kanban-empty">Nothing here.</p>}
        </section>
      ))}
    </div>
  )
}
