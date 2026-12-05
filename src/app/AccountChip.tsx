import { useT } from '../i18n/useT'
import { useAuth } from '../auth/AuthProvider'
import { ThemeToggle } from '../ui/ThemeToggle'
import { useSaveStatus } from '../store/activeBoard'
import { SaveIndicator } from '../ui/SaveIndicator'
import '../auth/auth.css'
import { navigate } from './router'

/** Back to the dashboard, who is signed in, and sign out. Floats over the canvas. */
/** The save state is the open board's (it includes edits waiting in the retry queue, which `api.status` can't see). */
export function AccountChip({ onBack, onAskAi }: { onBack: () => void; onAskAi?: () => void }) {
  const t = useT()
  const status = useSaveStatus()
  const { session, busy, signOut } = useAuth()
  if (!session) return null
  return (
    <div className="account-chip">
      <button type="button" onClick={onBack}>← {t('nav.back')}</button>
      {onAskAi && <button type="button" onClick={onAskAi}>✨ {t('ai.open')}</button>}
      <SaveIndicator status={status} />
      <ThemeToggle compact />
      <button type="button" className="account-email" title={t('profile.open')} onClick={() => navigate('/profile')}>{session.user.email}</button>
      <button type="button" disabled={busy} onClick={() => void signOut()}>{t('auth.signOut')}</button>
    </div>
  )
}
