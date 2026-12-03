import { TOOLS, type Tool } from './tools'
import './toolbar.css'

/** Floating left toolbar. Editing tools are hidden for viewers and commenters. */
export function Toolbar({ tool, onTool, canEdit, onAskAi }: { tool: Tool; onTool: (t: Tool) => void; canEdit: boolean; onAskAi: () => void }) {
  return (
    <div className="toolbar panel" role="toolbar" aria-label="Canvas tools" aria-orientation="vertical">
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
  )
}
