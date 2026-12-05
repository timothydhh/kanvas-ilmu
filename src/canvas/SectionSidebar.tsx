import { useState } from 'react'
import { InlineEdit } from './InlineEdit'
import type { Section } from './sections'
import './section-sidebar.css'

/**
 * A retractable sidebar listing the canvas's sections. Click a section to fly
 * the camera to it. The owner can add one (which starts a draw on the canvas),
 * rename, or remove. Sections are invisible on the canvas except while drawing
 * or when highlighted from here.
 */
export function SectionSidebar({
  sections,
  canEdit,
  collapsed,
  drawing,
  activeId,
  onToggle,
  onJump,
  onStartDraw,
  onRename,
  onRemove,
  onHover,
}: {
  sections: readonly Section[]
  canEdit: boolean
  collapsed: boolean
  drawing: boolean
  activeId: string | null
  onToggle: () => void
  onJump: (s: Section) => void
  onStartDraw: () => void
  onRename: (id: string, name: string) => void
  onRemove: (id: string) => void
  onHover: (id: string | null) => void
}) {
  const [editing, setEditing] = useState<string | null>(null)

  return (
    <div className={`section-sidebar${collapsed ? ' is-collapsed' : ''}`}>
      <button
        type="button"
        className="section-tab panel"
        aria-expanded={!collapsed}
        aria-label={collapsed ? 'Show sections' : 'Hide sections'}
        title={collapsed ? 'Show sections' : 'Hide sections'}
        onClick={onToggle}
      >
        <span aria-hidden className="tab-chevron">{collapsed ? '▸' : '◂'}</span>
        <span aria-hidden className="tab-ico">≡</span>
      </button>

      <nav className="section-panel panel" aria-label="Canvas sections" hidden={collapsed}>
        <div className="section-head">
          <h3>Sections</h3>
          {canEdit && (
            <button
              type="button"
              className={`section-add${drawing ? ' is-armed' : ''}`}
              onClick={onStartDraw}
              title={drawing ? 'Draw a section on the canvas…' : 'Add a section'}
            >
              {drawing ? 'Draw on canvas…' : '+ Add'}
            </button>
          )}
        </div>

        {sections.length === 0 ? (
          <p className="section-empty">
            No sections yet.{canEdit ? ' Click “+ Add”, then drag a region on the canvas to name an area you can jump back to.' : ''}
          </p>
        ) : (
          <ul className="section-list">
            {sections.map((s) => (
              <li
                key={s.id}
                className={s.id === activeId ? 'is-active' : ''}
                onMouseEnter={() => onHover(s.id)}
                onMouseLeave={() => onHover(null)}
              >
                {editing === s.id ? (
                  <InlineEdit
                    initial={s.name}
                    label="Section name"
                    maxLength={60}
                    onCancel={() => setEditing(null)}
                    onCommit={(v) => { setEditing(null); onRename(s.id, v) }}
                  />
                ) : (
                  <button type="button" className="section-jump" onClick={() => onJump(s)}>
                    <span className="section-dot" aria-hidden />
                    <span className="section-name">{s.name}</span>
                  </button>
                )}
                {canEdit && editing !== s.id && (
                  <span className="section-actions">
                    <button type="button" aria-label={`Rename ${s.name}`} title="Rename" onClick={() => setEditing(s.id)}>✎</button>
                    <button type="button" aria-label={`Remove ${s.name}`} title="Remove" onClick={() => onRemove(s.id)}>×</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </nav>
    </div>
  )
}
