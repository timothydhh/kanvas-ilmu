import { useT } from '../i18n/useT'
import { useAuth } from '../auth/AuthProvider'
import { ThemeToggle } from '../ui/ThemeToggle'
import type { KanvasApi } from '../shared/api'
import { SaveIndicator, useApiSaveStatus } from '../ui/SaveIndicator'
import '../auth/auth.css'

/** Back to the dashboard, who is signed in, and sign out. Floats over the canvas. */
/** The save state comes from `api.status` until Kiro's board store exposes `useSaveStatus()` (track-a-agents.md §2). */
export function AccountChip({ api, onBack }: { api: KanvasApi; onBack: () => void }) {
  const t = useT()
  const status = useApiSaveStatus(api)
  const { session, busy, signOut } = useAuth()
  if (!session) return null
  return (
    <div className="account-chip">
      <button type="button" onClick={onBack}>← {t('nav.back')}</button>
      <SaveIndicator status={status} />
      <ThemeToggle compact />
      <span>{session.user.email}</span>
      <button type="button" disabled={busy} onClick={() => void signOut()}>{t('auth.signOut')}</button>
    </div>
  )
}
