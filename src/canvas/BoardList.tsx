/**
 * A3.3 (PM5): list view. A sortable, semantic table of every node, one row each.
 * Doubles as a screen-reader outline (aria-sort on headers). Read-only beyond
 * opening the brief in this iteration.
 */
import type { ListRow, ListSortKey, SortDir } from './boardViews'
import './board-views.css'

interface Props {
  rows: ListRow[]
  sortKey: ListSortKey
  sortDir: SortDir
  onSort: (key: ListSortKey) => void
  onOpen: (id: string) => void
}

const COLUMNS: { key: ListSortKey; label: string }[] = [
  { key: 'title', label: 'Title' },
  { key: 'kind', label: 'Kind' },
  { key: 'cluster', label: 'Box' },
  { key: 'status', label: 'Status' },
  { key: 'priority', label: 'Priority' },
  { key: 'dueDate', label: 'Due' },
]

export function BoardList({ rows, sortKey, sortDir, onSort, onOpen }: Props) {
  return (
    <div className="list-view">
      <table className="node-table">
        <thead>
          <tr>
            {COLUMNS.map((col) => (
              <th key={col.key} aria-sort={sortKey === col.key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button type="button" className="th-sort" onClick={() => onSort(col.key)}>
                  {col.label}
                  {sortKey === col.key && <span aria-hidden> {sortDir === 'asc' ? '▲' : '▼'}</span>}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.node.id}
              tabIndex={0}
              onClick={() => onOpen(r.node.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onOpen(r.node.id)
                }
              }}
            >
              <td>
                {r.node.title}
                {r.blocked && <span className="list-blocked" title="Blocked"> ⛔</span>}
              </td>
              <td className="cap">{r.node.kind}</td>
              <td>{r.clusterName}</td>
              <td>{r.statusLabel}</td>
              <td>{r.priority ?? ''}</td>
              <td>{r.dueDate ?? ''}</td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr><td colSpan={COLUMNS.length} className="list-empty">No nodes yet.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
