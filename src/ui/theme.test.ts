import { describe, expect, it } from 'vitest'
import { getResolvedTheme, parsePreference, resolveTheme, setThemePreference } from './theme'

describe('parsePreference', () => {
  it('accepts the three choices and defaults to system', () => {
    expect(['light', 'dark', 'system'].map(parsePreference)).toEqual(['light', 'dark', 'system'])
    expect(parsePreference(null)).toBe('system')
    expect(parsePreference(undefined)).toBe('system')
    expect(parsePreference('purple')).toBe('system')
  })
})

describe('resolveTheme', () => {
  it('follows the system only on "system"', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
  })
})

describe('getResolvedTheme (what the sun/moon switch reads)', () => {
  it('tracks an explicit light/dark preference', () => {
    setThemePreference('light')
    expect(getResolvedTheme()).toBe('light')
    setThemePreference('dark')
    expect(getResolvedTheme()).toBe('dark')
  })
})
