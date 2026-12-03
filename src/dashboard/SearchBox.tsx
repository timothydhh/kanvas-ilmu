import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useT } from '../i18n/useT'
import type { Id } from '../shared/types'
import { search, type SearchDoc, type SearchHit } from './search'
import './search.css'

function Marked({ text, start, length }: { text: string; start: number; length: number }) {
  if (!length) return <>{text}</>
  return <>{text.slice(0, start)}<mark>{text.slice(start, start + length)}</mark>{text.slice(start + length)}</>
}

/** Global search (D7) as an ARIA combobox: type, arrow keys, Enter to jump, Esc to close. Press `/` to focus it. */
export function SearchBox({ docs, loading, onFirstUse, onPick }: {
  docs: readonly SearchDoc[]
  loading: boolean
  /** Called when the user starts typing, so the boards can be fetched lazily. */
  onFirstUse: () => void
  onPick: (boardId: Id, nodeId?: Id) => void
}) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const hits: SearchHit[] = query.trim() ? search(docs, query) : []

  // `/` focuses the search anywhere on the dashboard, unless you're already typing in a field.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return
      e.preventDefault()
      input.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const pick = (hit: SearchHit) => {
    setOpen(false)
    setQuery('')
    onPick(hit.doc.boardId, hit.doc.nodeId)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, Math.max(0, hits.length - 1))) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
    else if (e.key === 'Enter' && open && hits[active]) { e.preventDefault(); pick(hits[active]) }
    else if (e.key === 'Escape') { if (open || query) { e.preventDefault(); setOpen(false); setQuery('') } }
  }

  const showPanel = open && query.trim() !== ''
  return (
    <div className="search" role="search">
      <input
        ref={input}
        type="search"
        role="combobox"
        aria-expanded={showPanel}
        aria-controls={listId}
        aria-activedescendant={showPanel && hits[active] ? `${listId}-${active}` : undefined}
        aria-autocomplete="list"
        aria-label={t('search.label')}
        placeholder={t('search.placeholder')}
        value={query}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(0); onFirstUse() }}
        onFocus={() => { setOpen(true); if (query) onFirstUse() }}
        onBlur={() => setTimeout(() => setOpen(false), 120)} // lets a click on a result land first
        onKeyDown={onKeyDown}
      />
      {showPanel && (
        <div className="search-panel">
          <ul id={listId} role="listbox" aria-label={t('search.results')}>
            {hits.map((h, i) => (
              <li
                key={`${h.doc.boardId}:${h.doc.nodeId ?? 'p'}`}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={i === active ? 'on' : ''}
                onMouseDown={(e) => { e.preventDefault(); pick(h) }}
                onMouseEnter={() => setActive(i)}
              >
                <span className="hit-kind">{h.doc.kind === 'project' ? t('search.project') : t('search.node')}</span>
                <span className="hit-main">
                  <span className="hit-title">{h.where === 'title' ? <Marked text={h.text} start={h.start} length={h.length} /> : h.doc.title}</span>
                  {h.where === 'body' && <small className="hit-snippet"><Marked text={h.text} start={h.start} length={h.length} /></small>}
                  {h.doc.kind === 'node' && <small className="hit-where">{t('search.in', { project: h.doc.projectName })}</small>}
                </span>
              </li>
            ))}
          </ul>
          {!hits.length && <p className="search-empty" role="status">{loading ? t('search.loading') : t('search.empty')}</p>}
          {hits.length > 0 && loading && <p className="search-empty" role="status">{t('search.loading')}</p>}
        </div>
      )}
    </div>
  )
}
