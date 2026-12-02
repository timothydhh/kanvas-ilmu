import { useEffect, useRef, type ReactNode } from 'react'
import { useT } from '../i18n/useT'
import './ui.css'

/** Modal built on the native <dialog>: focus trap, Esc to close, backdrop. */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const t = useT()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
    // No close() on cleanup: it fires 'close' (and onClose) when StrictMode remounts. Unmounting removes the dialog anyway.
  }, [])
  return (
    <dialog ref={ref} className="ui-dialog" aria-label={title} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="ui-dialog-body">
        <header>
          <h2>{title}</h2>
          <button type="button" className="ui-icon-btn" aria-label={t('common.close')} onClick={onClose}>×</button>
        </header>
        {children}
      </div>
    </dialog>
  )
}
