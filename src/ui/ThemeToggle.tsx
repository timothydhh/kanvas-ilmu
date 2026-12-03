import { useT } from '../i18n/useT'
import type { StringKey } from '../i18n'
import { THEME_PREFERENCES, useThemePreference, type ThemePreference } from './theme'
import './theme.css'

const ICON: Record<ThemePreference, string> = { system: '🖥', light: '☀️', dark: '🌙' }
const LABEL: Record<ThemePreference, StringKey> = { system: 'theme.system', light: 'theme.light', dark: 'theme.dark' }

/** System / Light / Dark, as a small radio group. `compact` shows only the icons. */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const t = useT()
  const [pref, setPref] = useThemePreference()
  return (
    <div className={`theme-toggle${compact ? ' compact' : ''}`} role="radiogroup" aria-label={t('theme.label')}>
      {THEME_PREFERENCES.map((p) => (
        <button
          key={p}
          type="button"
          role="radio"
          aria-checked={pref === p}
          aria-label={t(LABEL[p])}
          title={t(LABEL[p])}
          className={pref === p ? 'on' : ''}
          onClick={() => setPref(p)}
        >
          <span aria-hidden="true">{ICON[p]}</span>
          {!compact && <span>{t(LABEL[p])}</span>}
        </button>
      ))}
    </div>
  )
}
