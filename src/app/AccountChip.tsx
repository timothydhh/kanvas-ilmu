import { useEffect, useRef, useState } from 'react'
import { useT } from '../i18n/useT'
import { useAuth } from '../auth/AuthProvider'
import { ThemeSwitch } from '../ui/ThemeSwitch'
import { useSaveStatus } from '../store/activeBoard'
import { SaveIndicator } from '../ui/SaveIndicator'
import '../auth/auth.css'
import { navigate } from './router'

/**
 * The top-right account cluster: a sun/moon theme switch and a hamburger button
 * that opens a small menu (back to Projects, Ask AI, Profile, Sign out, save
 * state). It sits in a corner instead of a bar across the top, so it never
 * covers the board header or the canvas.
 *
 * The save state is the open board's (it includes edits waiting in the retry
 * queue, which `api.status` can't see).
 */
export function AccountChip({ onBack, onAskAi }: { onBack: () => void; onAskAi?: () => void }) {
  const t = useT()
  const status = useSaveStatus()
  const { session, busy, signOut } = useAuth()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  // Close the menu on an outside click or Escape.
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey) }
  }, [open])

  if (!session) return null
  const email = session.user.email

  return (
    <div className="account-cluster" ref={root}>
      <ThemeSwitch />
      <div className="account-menu-wrap">
        <button
          type="button"
          className={`account-burger${open ? ' is-open' : ''}`}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={open ? t('nav.menuClose') : t('nav.menuOpen')}
          title={t('nav.menu')}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="burger-lines" aria-hidden="true"><i /><i /><i /></span>
        </button>

        {open && (
          <div className="account-pop panel" role="menu" aria-label={t('nav.menu')}>
            <button type="button" role="menuitem" className="account-pop-item" onClick={() => { setOpen(false); onBack() }}>
              <span aria-hidden>←</span> {t('nav.back')}
            </button>
            {onAskAi && (
              <button type="button" role="menuitem" className="account-pop-item" onClick={() => { setOpen(false); onAskAi() }}>
                <span aria-hidden>✨</span> {t('ai.open')}
              </button>
            )}
            <div className="account-pop-sep" />
            <button type="button" role="menuitem" className="account-pop-item account-pop-email" title={t('profile.open')} onClick={() => { setOpen(false); navigate('/profile') }}>
              <span aria-hidden className="account-avatar">{(email[0] ?? '?').toUpperCase()}</span>
              <span className="account-pop-email-text">{email}</span>
            </button>
            <div className="account-pop-status"><SaveIndicator status={status} /></div>
            <div className="account-pop-sep" />
            <button type="button" role="menuitem" className="account-pop-item account-pop-signout" disabled={busy} onClick={() => void signOut()}>
              <span aria-hidden>⎋</span> {t('auth.signOut')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
