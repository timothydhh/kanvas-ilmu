import { useState } from 'react'
import type { KanvasApi } from '../shared/api'
import type { SourceRef } from '../shared/types'
import './sources.css'

type FileApi = Pick<KanvasApi['files'], 'get'>

/**
 * Open a file source in a new tab, at its page for a PDF. The signed URL is
 * fetched on click (files.get), so it's fresh and never stored.
 */
async function openSource(api: FileApi, ref: SourceRef) {
  const file = await api.get(ref.fileId)
  const isPdf = file.mimeType === 'application/pdf' || /\.pdf$/i.test(file.name)
  const url = isPdf && ref.page ? `${file.url}#page=${ref.page}` : file.url
  window.open(url, '_blank', 'noopener,noreferrer')
}

/** The "from slide 12" links under a node's content. Each opens the file at its page. */
export function Sources({ api, sources, label = 'Sources' }: { api?: FileApi; sources: readonly SourceRef[]; label?: string }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState(false)
  if (sources.length === 0) return null
  const open = async (ref: SourceRef, key: string) => {
    if (!api) return
    setBusy(key)
    setError(false)
    try {
      await openSource(api, ref)
    } catch {
      setError(true)
    } finally {
      setBusy(null)
    }
  }
  return (
    <section className="sources">
      {label && <h4>{label}</h4>}
      <ul>
        {sources.map((s, i) => {
          const key = `${s.fileId}-${s.page ?? 0}-${i}`
          return (
            <li key={key}>
              <button type="button" disabled={!api || busy === key} onClick={() => void open(s, key)} title={s.quote}>
                <span aria-hidden>📄</span>
                {s.page ? `Page ${s.page}` : 'Open file'}
                {s.quote && <em>“{s.quote.length > 60 ? `${s.quote.slice(0, 59)}…` : s.quote}”</em>}
              </button>
            </li>
          )
        })}
      </ul>
      {error && <p className="muted small">Couldn't open that file. It may have been removed.</p>}
    </section>
  )
}
