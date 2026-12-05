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

/**
 * U3: a locked scope chip narrows the list to one box and the nodes inside it.
 * `scopeBoxId` is the locked box's id; `boxOfNode` maps a node command id to its
 * box id. With no scope, every item passes. Pure, so it is unit-tested.
 */
export function filterWithScope(
  items: readonly Command[],
  query: string,
  scopeBoxId: string | null,
  boxOfNode: (nodeCommandId: string) => string | null,
  limit = 40,
): Command[] {
  const scoped = scopeBoxId
    ? items.filter((c) => (c.group === 'Box' ? c.id === scopeBoxId : c.group === 'Node' ? boxOfNode(c.id) === scopeBoxId : true))
    : items
  return filterCommands(scoped, query, limit)
}

/** Cmd/Ctrl+K: type to run an action or jump to a node or box (T10). U3: lock a box as a scope chip. */
export function CommandPalette({ items, onClose, scopeBoxOf }: { items: readonly Command[]; onClose: () => void; scopeBoxOf?: (nodeCommandId: string) => string | null }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  // U3: a locked box scope. Chip shows its label; Backspace on an empty query clears it.
  const [scope, setScope] = useState<{ id: string; label: string } | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const shown = useMemo(
    () => filterWithScope(items, query, scope?.id ?? null, scopeBoxOf ?? (() => null)),
    [items, query, scope, scopeBoxOf],
  )
  const index = Math.min(active, Math.max(0, shown.length - 1))

  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index])

  const choose = (c: Command | undefined) => {
    if (!c) return
    // U3: Enter on a box locks it as a scope chip (local search within it) instead of leaving the palette.
    if (c.group === 'Box' && scopeBoxOf && !scope) {
      setScope({ id: c.id, label: c.label })
      setQuery('')
      setActive(0)
      return
    }
    onClose()
    // After the palette is gone, so the action's own focus handling (e.g. a rename field) isn't fighting it.
    window.setTimeout(c.run, 0)
  }

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette panel" role="dialog" aria-modal="true" aria-label="Command palette" onMouseDown={(e) => e.stopPropagation()}>
        {scope && (
          <div className="palette-scope">
            <span className="scope-chip">
              in {scope.label}
              <button type="button" aria-label="Clear scope" onClick={() => setScope(null)}>✕</button>
            </span>
          </div>
        )}
        <div className="palette-search">
          <span className="palette-search-ico" aria-hidden>🔍</span>
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={shown[index] ? `pal-${shown[index].id}` : undefined}
            placeholder="Search nodes, boxes and actions…"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActive(0) }}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(index + 1, shown.length - 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(index - 1, 0)) }
              else if (e.key === 'Enter') { e.preventDefault(); choose(shown[index]) }
              else if (e.key === 'Backspace' && query === '' && scope) { e.preventDefault(); setScope(null) }
              else if (e.key === 'Escape') { e.preventDefault(); if (scope) setScope(null); else onClose() }
            }}
          />
        </div>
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
