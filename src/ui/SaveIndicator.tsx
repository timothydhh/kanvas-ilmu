import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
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

/**
 * What a screen reader should hear when the status changes, or null for silence. Saving and saved flip on
 * every edit, so they stay quiet; problems are announced, and so is the recovery from one.
 */
export function announcement(previous: SaveStatus, next: SaveStatus): SaveStatus | null {
  if (next === 'offline' || next === 'error') return next
  if (next === 'saved' && (previous === 'offline' || previous === 'error')) return next
  return null
}

/** Dot + label (PRD F5). The visible label is not a live region; a hidden one announces only what announcement() allows. */
export function SaveIndicator({ status }: { status: SaveStatus }) {
  const t = useT()
  const previous = useRef<SaveStatus>(status)
  const [spoken, setSpoken] = useState<SaveStatus | null>(null)
  useEffect(() => {
    const say = announcement(previous.current, status)
    previous.current = status
    if (say) setSpoken(say)
  }, [status])
  return (
    <>
      <span className={`save-indicator ${status}`}>
        <i aria-hidden="true" />
        <span>{t(SAVE_LABEL[status])}</span>
      </span>
      <span className="sr-only" role={spoken === 'error' ? 'alert' : 'status'} aria-live={spoken === 'error' ? 'assertive' : 'polite'}>
        {spoken ? t(SAVE_LABEL[spoken]) : ''}
      </span>
    </>
  )
}
