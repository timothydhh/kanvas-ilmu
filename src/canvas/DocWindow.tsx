import { htmlToMd, mdToHtml } from './docFormat'
import './doc-window.css'

/**
 * A node's notes as a Notion/Docs-style document — a floating, draggable,
 * resizable window (NOT fullscreen) with a formatting toolbar. Edits the node's
 * `content` (stored as Markdown, no contract change): we show it as rich HTML in
 * a contentEditable and save back to Markdown.
 *
 * Formatting uses the browser's built-in rich-text commands (bold, italic,
 * headings, lists, quote) — no editor dependency. Read-only for viewers.
 */
import { useEffect, useRef, useState } from 'react'

interface Props {
  title: string
  /** The node's content as Markdown. */
  content: string
  canEdit: boolean
  onClose: () => void
  /** Save the edited content back as Markdown (`null` clears it). */
  onSave: (markdown: string | null) => void
}

type Cmd = { id: string; label: string; icon: string; run: (exec: (c: string, v?: string) => void) => void; title: string }

const COMMANDS: Cmd[] = [
  { id: 'h1', label: 'H1', icon: 'H1', title: 'Heading 1', run: (e) => e('formatBlock', 'H1') },
  { id: 'h2', label: 'H2', icon: 'H2', title: 'Heading 2', run: (e) => e('formatBlock', 'H2') },
  { id: 'h3', label: 'H3', icon: 'H3', title: 'Heading 3', run: (e) => e('formatBlock', 'H3') },
  { id: 'p', label: 'Body', icon: '¶', title: 'Body text', run: (e) => e('formatBlock', 'P') },
  { id: 'bold', label: 'Bold', icon: 'B', title: 'Bold (⌘B)', run: (e) => e('bold') },
  { id: 'italic', label: 'Italic', icon: 'I', title: 'Italic (⌘I)', run: (e) => e('italic') },
  { id: 'ul', label: 'List', icon: '•', title: 'Bulleted list', run: (e) => e('insertUnorderedList') },
  { id: 'ol', label: 'Numbered', icon: '1.', title: 'Numbered list', run: (e) => e('insertOrderedList') },
  { id: 'quote', label: 'Quote', icon: '❝', title: 'Quote', run: (e) => e('formatBlock', 'BLOCKQUOTE') },
]

export function DocWindow({ title, content, canEdit, onClose, onSave }: Props) {
  const editor = useRef<HTMLDivElement>(null)
  // Window position (centred-ish) and size; draggable by the header, resizable by the corner.
  const [pos, setPos] = useState(() => ({ x: Math.max(24, window.innerWidth / 2 - 300), y: Math.max(64, window.innerHeight / 2 - 260) }))
  const [size, setSize] = useState({ w: 600, h: 520 })

  // Seed the editor once from the Markdown content.
  useEffect(() => {
    if (editor.current) editor.current.innerHTML = mdToHtml(content) || '<p><br/></p>'
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const save = () => {
    if (!canEdit || !editor.current) return
    const md = htmlToMd(editor.current.innerHTML)
    onSave(md.trim() ? md : null)
  }

  const exec = (cmd: string, value?: string) => {
    editor.current?.focus()
    try { document.execCommand(cmd, false, value) } catch { /* execCommand is best-effort */ }
  }

  // Esc closes (after saving); keep canvas shortcuts off while typing here.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); save(); onClose() }
    }
    const el = editor.current?.closest('.doc-window')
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
    const move = (ev: PointerEvent) => setSize({ w: Math.max(360, sw + (ev.clientX - sx)), h: Math.max(260, sh + (ev.clientY - sy)) })
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div
      className="doc-window panel"
      role="dialog"
      aria-label={`Notes — ${title}`}
      style={{ left: pos.x, top: pos.y, width: size.w, height: size.h }}
    >
      <header className="doc-head" onPointerDown={startDrag}>
        <span className="doc-dot" aria-hidden>📝</span>
        <span className="doc-title">{title}</span>
        <button type="button" className="doc-close" aria-label="Close notes" onClick={() => { save(); onClose() }}>✕</button>
      </header>

      {canEdit && (
        <div className="doc-toolbar" role="toolbar" aria-label="Text formatting">
          {COMMANDS.map((c, i) => (
            <button
              key={c.id}
              type="button"
              title={c.title}
              aria-label={c.title}
              className={`doc-tool${c.id === 'bold' ? ' is-bold' : c.id === 'italic' ? ' is-italic' : ''}`}
              // Keep focus in the editor so the command applies to the selection.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { c.run(exec); save() }}
              data-sep={i === 3 || i === 5 ? 'true' : undefined}
            >
              {c.icon}
            </button>
          ))}
        </div>
      )}

      <div
        ref={editor}
        className="doc-editor"
        contentEditable={canEdit}
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        spellCheck
        onBlur={save}
        data-placeholder="Write your notes… use the toolbar for headings, bold, lists."
      />

      {canEdit && <span className="doc-resize" title="Drag to resize" onPointerDown={startResize} />}
    </div>
  )
}
