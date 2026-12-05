import { TOOLS, type Tool } from './tools'
import './toolbar.css'

/**
 * Floating left toolbar. Editing tools are hidden for viewers and commenters.
 * Retractable: the collapse tab slides the tools out of the way so the canvas
 * breathes; the active tool stays visible on the tab while collapsed.
 */
export function Toolbar({ tool, onTool, canEdit, onAskAi, collapsed, onToggle }: {
  tool: Tool
  onTool: (t: Tool) => void
  canEdit: boolean
  onAskAi: () => void
  collapsed: boolean
  onToggle: () => void
}) {
  const active = TOOLS.find((t) => t.id === tool)
  return (
    <div className={`toolbar-wrap${collapsed ? ' is-collapsed' : ''}`}>
      <button
        type="button"
        className="toolbar-tab panel"
        aria-expanded={!collapsed}
        aria-label={collapsed ? 'Show tools' : 'Hide tools'}
        title={collapsed ? 'Show tools' : 'Hide tools'}
        onClick={onToggle}
      >
        <span aria-hidden className="tab-chevron">{collapsed ? '▸' : '◂'}</span>
        {collapsed && active && <span aria-hidden className="tab-active">{active.icon}</span>}
      </button>
      <div className="toolbar panel" role="toolbar" aria-label="Canvas tools" aria-orientation="vertical" hidden={collapsed}>
        {TOOLS.filter((t) => canEdit || !t.edit).map((t) => (
          <button
            key={t.id}
            type="button"
            className={tool === t.id ? 'on' : ''}
            aria-pressed={tool === t.id}
            title={`${t.label} (${t.key.toUpperCase()}): ${t.hint}`}
            aria-keyshortcuts={t.key.toUpperCase()}
            onClick={() => onTool(t.id)}
          >
            <span aria-hidden>{t.icon}</span>
            <span className="sr-only">{t.label}</span>
            <kbd>{t.key.toUpperCase()}</kbd>
          </button>
        ))}
        {canEdit && (
          <>
            <hr />
            <button type="button" disabled title="Upload (U): arrives with import" aria-keyshortcuts="U">
              <span aria-hidden>⤴</span>
              <span className="sr-only">Upload (not available yet)</span>
              <kbd>U</kbd>
            </button>
            <button type="button" title="Ask AI (/): generate or expand a map" aria-keyshortcuts="/" onClick={onAskAi}>
              <span aria-hidden>✨</span>
              <span className="sr-only">Ask AI</span>
              <kbd>/</kbd>
            </button>
          </>
        )}
      </div>
    </div>
  )
}
