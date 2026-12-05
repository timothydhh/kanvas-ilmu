import { mdToHtml } from './docFormat'
import './ai-explain-window.css'

/**
 * A floating pop-up that shows the assistant's answer about a node — separate
 * from the node's own notes (DocWindow). The AI never overwrites the notes here;
 * it explains the node more deeply, and the user can ask follow-ups ("explain
 * simpler", "give an example") that build up a short thread.
 *
 * Draggable by the header, resizable by the corner, Esc closes. Read-only output
 * rendered from Markdown through the shared mdToHtml converter (no dependency).
 */
import { useEffect, useRef, useState } from 'react'

/** One exchange in the explanation thread. */
export interface ExplainTurn {
  /** The question that produced this answer (the first one is the auto "explain this node"). */
  question: string
  /** The AI's answer as Markdown, or null while it streams / if it failed. */
  answer: string | null
  error?: string
}

interface Props {
  title: string
  turns: ExplainTurn[]
  busy: boolean
  /** Ask a follow-up question; the parent appends a turn and calls the model. */
  onAsk: (question: string) => void
  onClose: () => void
}

export function AiExplainWindow({ title, turns, busy, onAsk, onClose }: Props) {
  const [pos, setPos] = useState(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768
    return { x: Math.min(vw - 440, Math.max(24, vw / 2 + 140)), y: Math.max(64, vh / 2 - 260) }
  })
  const [size, setSize] = useState({ w: 420, h: 520 })
  const [q, setQ] = useState('')
  const bodyRef = useRef<HTMLDivElement>(null)

  // Keep the newest answer in view as the thread grows.
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [turns, busy])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
    }
    const el = bodyRef.current?.closest('.ai-explain')
    el?.addEventListener('keydown', onKey as EventListener)
    return () => el?.removeEventListener('keydown', onKey as EventListener)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const startDrag = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const sx = e.clientX - pos.x
    const sy = e.clientY - pos.y
    const move = (ev: PointerEvent) => setPos({ x: Math.max(0, ev.clientX - sx), y: Math.max(0, ev.clientY - sy) })
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const startResize = (e: React.PointerEvent) => {
    e.stopPropagation()
    const sw = size.w
    const sh = size.h
    const sx = e.clientX
    const sy = e.clientY
    const move = (ev: PointerEvent) => setSize({ w: Math.max(320, sw + (ev.clientX - sx)), h: Math.max(240, sh + (ev.clientY - sy)) })
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const text = q.trim()
    if (!text || busy) return
    onAsk(text)
    setQ('')
  }

  return (
    <div
      className="ai-explain panel"
      role="dialog"
      aria-label={`AI explanation — ${title}`}
      style={{ left: pos.x, top: pos.y, width: size.w, height: size.h }}
    >
      <header className="ai-explain-head" onPointerDown={startDrag}>
        <span className="ai-explain-dot" aria-hidden>✦</span>
        <span className="ai-explain-title">AI · {title}</span>
        <button type="button" className="ai-explain-close" aria-label="Close explanation" onClick={onClose}>✕</button>
      </header>

      <div className="ai-explain-body" ref={bodyRef}>
        {turns.length === 0 && !busy && (
          <p className="ai-explain-empty">Ask the AI to explain this node.</p>
        )}
        {turns.map((t, i) => (
          <div className="ai-explain-turn" key={i}>
            {t.question && <div className="ai-explain-q">{t.question}</div>}
            {t.answer != null ? (
              <div className="ai-explain-a" dangerouslySetInnerHTML={{ __html: mdToHtml(t.answer) || '' }} />
            ) : t.error ? (
              <div className="ai-explain-err">{t.error}</div>
            ) : (
              <div className="ai-explain-a is-pending" aria-live="polite">Thinking…</div>
            )}
          </div>
        ))}
        {busy && turns.every((t) => t.answer != null || t.error) && (
          <div className="ai-explain-a is-pending" aria-live="polite">Thinking…</div>
        )}
      </div>

      <form className="ai-explain-ask" onSubmit={submit}>
        <input
          className="ai-explain-input"
          value={q}
          disabled={busy}
          placeholder="Ask a follow-up — e.g. “explain simpler”, “give an example”"
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit" className="btn btn-primary ai-explain-go" disabled={busy || !q.trim()}>{busy ? '…' : 'Ask'}</button>
      </form>

      <span className="ai-explain-resize" title="Drag to resize" onPointerDown={startResize} />
    </div>
  )
}
