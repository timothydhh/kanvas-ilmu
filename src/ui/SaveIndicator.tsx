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
 * What a screen reader should hear as the status changes, and whether a problem is still outstanding.
 * Saving and saved flip on every edit, so they stay quiet. A problem (offline, error) is announced, and so is
 * the recovery: a real recovery goes offline → saving → saved, so what matters is whether a problem is
 * outstanding, not what the previous status was.
 */
export function announce(problem: boolean, next: SaveStatus): { problem: boolean; say: SaveStatus | null } {
  if (next === 'offline' || next === 'error') return { problem: true, say: next }
  if (next === 'saved' && problem) return { problem: false, say: 'saved' }
  return { problem, say: null } // saving (or saved with nothing wrong) keeps the state and stays quiet
}

/** Dot + label (PRD F5). The visible label is not a live region; a hidden one announces only what announcement() allows. */
export function SaveIndicator({ status }: { status: SaveStatus }) {
  const t = useT()
  const problem = useRef(false)
  const [spoken, setSpoken] = useState<SaveStatus | null>(null)
  useEffect(() => {
    const next = announce(problem.current, status)
    problem.current = next.problem
    if (next.say) setSpoken(next.say)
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
