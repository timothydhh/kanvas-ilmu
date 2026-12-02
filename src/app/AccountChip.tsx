import { useT } from '../i18n/useT'
import { useAuth } from '../auth/AuthProvider'
import '../auth/auth.css'

/** Back to the dashboard, who is signed in, and sign out. Floats over the canvas. */
export function AccountChip({ onBack }: { onBack: () => void }) {
  const t = useT()
  const { session, busy, signOut } = useAuth()
  if (!session) return null
  return (
    <div className="account-chip">
      <button type="button" onClick={onBack}>← {t('nav.back')}</button>
      <span>{session.user.email}</span>
      <button type="button" disabled={busy} onClick={() => void signOut()}>{t('auth.signOut')}</button>
    </div>
  )
}
