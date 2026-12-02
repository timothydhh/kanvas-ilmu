import { useSyncExternalStore } from 'react'
import { getLocale, subscribeLocale, t } from './index'

/** `const t = useT()` in a component: re-renders when the language changes. */
export function useT(): typeof t {
  useSyncExternalStore(subscribeLocale, getLocale)
  return t
}
