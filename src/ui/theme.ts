/** Light / dark / follow-the-system. The pure parts are separate so they can be tested without a browser. */
import { useSyncExternalStore } from 'react'

export type ThemePreference = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

export const THEME_KEY = 'kanvas.theme'
export const THEME_PREFERENCES: readonly ThemePreference[] = ['system', 'light', 'dark']

export function parsePreference(raw: string | null | undefined): ThemePreference {
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system'
}

export function resolveTheme(pref: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  return pref === 'system' ? (systemPrefersDark ? 'dark' : 'light') : pref
}

// ---------------------------------------------------------------- browser side

const listeners = new Set<() => void>()
let preference: ThemePreference = 'system'
let resolved: ResolvedTheme = 'dark'

const media = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null)

function apply() {
  resolved = resolveTheme(preference, media()?.matches ?? true)
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = resolved
  document.documentElement.style.colorScheme = resolved
}

/** Read the saved choice and apply it. Call once before the first render so there is no flash. */
export function initTheme(): void {
  try {
    preference = parsePreference(window.localStorage.getItem(THEME_KEY))
  } catch {
    preference = 'system' // storage blocked (private mode, sandboxed frame)
  }
  apply()
  // Following the system: react when the OS switches between light and dark.
  media()?.addEventListener?.('change', () => {
    if (preference === 'system') { apply(); listeners.forEach((cb) => cb()) }
  })
}

export function setThemePreference(next: ThemePreference): void {
  preference = next
  try {
    window.localStorage.setItem(THEME_KEY, next)
  } catch {
    /* not persisted, still applied for this visit */
  }
  apply()
  listeners.forEach((cb) => cb())
}

export function getThemePreference(): ThemePreference {
  return preference
}

/** The theme actually in effect right now (`system` resolved against the OS). */
export function getResolvedTheme(): ResolvedTheme {
  return resolved
}

function subscribe(cb: () => void) {
  listeners.add(cb)
  return () => void listeners.delete(cb)
}

/** `[preference, setPreference]` for a toggle. */
export function useThemePreference(): [ThemePreference, (p: ThemePreference) => void] {
  return [useSyncExternalStore(subscribe, getThemePreference), setThemePreference]
}

/** The theme in effect right now — use to show a sun (light) or moon (dark) in the switch. */
export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(subscribe, getResolvedTheme, () => 'dark')
}
