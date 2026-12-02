import { useT } from '../i18n/useT'
import { useAuth } from '../auth/AuthProvider'
import '../auth/auth.css'

/** Who is signed in, with a sign-out button. Temporary home until the dashboard header exists. */
export function AccountChip() {
  const t = useT()
  const { session, busy, signOut } = useAuth()
  if (!session) return null
  return (
    <div className="account-chip">
      <span>{t('auth.signedInAs', { email: session.user.email })}</span>
      <button type="button" disabled={busy} onClick={() => void signOut()}>{t('auth.signOut')}</button>
    </div>
  )
}
