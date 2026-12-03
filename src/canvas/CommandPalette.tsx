import { useEffect, useMemo, useRef, useState } from 'react'
import './palette.css'

export interface Command {
  id: string
  label: string
  /** Where it goes in the list and what the right-hand tag says. */
  group: 'Action' | 'Node' | 'Box'
  hint?: string
  run: () => void
}

/** Every word you type must appear somewhere in the label, in any order. */
export function filterCommands(items: readonly Command[], query: string, limit = 40): Command[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const hits = items.filter((c) => words.every((w) => c.label.toLowerCase().includes(w)))
  // Actions first, then boxes, then nodes; a label that starts with the query beats one that only contains it.
  const rank = (c: Command) => (c.group === 'Action' ? 0 : c.group === 'Box' ? 1 : 2) * 2 + (words.length && c.label.toLowerCase().startsWith(words[0]) ? 0 : 1)
  return hits.sort((a, b) => rank(a) - rank(b)).slice(0, limit)
}

/** Cmd/Ctrl+K: type to run an action or jump to a node or box (T10). */
export function CommandPalette({ items, onClose }: { items: readonly Command[]; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const shown = useMemo(() => filterCommands(items, query), [items, query])
  const index = Math.min(active, Math.max(0, shown.length - 1))

  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index])

  const choose = (c: Command | undefined) => {
    if (!c) return
    onClose()
    // After the palette is gone, so the action's own focus handling (e.g. a rename field) isn't fighting it.
    window.setTimeout(c.run, 0)
  }

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette panel" role="dialog" aria-modal="true" aria-label="Command palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={shown[index] ? `pal-${shown[index].id}` : undefined}
          placeholder="Type a command, or a node or box name…"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setActive(0) }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(index + 1, shown.length - 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(index - 1, 0)) }
            else if (e.key === 'Enter') { e.preventDefault(); choose(shown[index]) }
            else if (e.key === 'Escape') { e.preventDefault(); onClose() }
          }}
        />
        <ul id="palette-list" ref={list} role="listbox">
          {shown.map((c, i) => (
            <li key={c.id} id={`pal-${c.id}`} role="option" aria-selected={i === index} className={i === index ? 'on' : ''} onMouseEnter={() => setActive(i)} onClick={() => choose(c)}>
              <span>{c.label}</span>
              <em>{c.hint ?? c.group}</em>
            </li>
          ))}
          {shown.length === 0 && <li className="empty">No matches</li>}
        </ul>
      </div>
    </div>
  )
}
