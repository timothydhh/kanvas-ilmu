import { useSyncExternalStore } from 'react'
import { useT } from '../i18n/useT'
import type { StringKey } from '../i18n'
import type { KanvasApi, SaveStatus } from '../shared/api'
import './save-indicator.css'

export const SAVE_LABEL: Record<SaveStatus, StringKey> = {
  saved: 'save.saved',
  saving: 'save.saving',
  offline: 'save.offline',
  error: 'save.error',
}

/** Live save state from C-2 `api.status` (the state across all pending writes). */
export function useApiSaveStatus(api: KanvasApi): SaveStatus {
  return useSyncExternalStore(api.status.subscribe, api.status.get)
}

/** Dot + label (PRD F5). Announced politely to screen readers; errors are assertive. */
export function SaveIndicator({ status }: { status: SaveStatus }) {
  const t = useT()
  return (
    <span className={`save-indicator ${status}`} role={status === 'error' ? 'alert' : 'status'} aria-live={status === 'error' ? 'assertive' : 'polite'}>
      <i aria-hidden="true" />
      <span>{t(SAVE_LABEL[status])}</span>
    </span>
  )
}
