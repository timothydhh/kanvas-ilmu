import { useSyncExternalStore } from 'react'
import { getSnapshot, subscribeLocale, t } from './index'

/** `const t = useT()` in a component: re-renders when the language changes. */
export function useT(): typeof t {
  useSyncExternalStore(subscribeLocale, getSnapshot)
  return t
}
