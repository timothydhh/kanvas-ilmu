import { useT } from '../i18n/useT'
import { useResolvedTheme, useThemePreference } from './theme'
import './theme.css'

/**
 * A single sun/moon switch for light vs dark. The knob slides and the icon it
 * carries is the theme currently in effect: a sun when light, a moon when dark.
 * Clicking flips to the other theme (setting an explicit preference, so it stops
 * following the system). The 3-way System/Light/Dark control is ThemeToggle.
 */
export function ThemeSwitch() {
  const t = useT()
  const resolved = useResolvedTheme()
  const [, setPref] = useThemePreference()
  const isDark = resolved === 'dark'
  const label = isDark ? t('theme.dark') : t('theme.light')
  return (
    <button
      type="button"
      className={`theme-switch${isDark ? ' is-dark' : ''}`}
      role="switch"
      aria-checked={isDark}
      aria-label={t('theme.label')}
      title={`${t('theme.label')}: ${label}`}
      onClick={() => setPref(isDark ? 'light' : 'dark')}
    >
      <span className="theme-switch-track" aria-hidden="true">
        <span className="theme-switch-sun">☀︎</span>
        <span className="theme-switch-moon">☾</span>
        <span className="theme-switch-knob" />
      </span>
    </button>
  )
}
