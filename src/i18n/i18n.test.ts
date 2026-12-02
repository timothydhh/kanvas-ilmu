import { afterEach, describe, expect, it } from 'vitest'
import { en } from './en'
import { getLocale, getSnapshot, registerLocale, setLocale, subscribeLocale, t, type StringKey } from './index'

afterEach(() => setLocale('en'))

describe('t', () => {
  it('returns English text and fills params', () => {
    expect(t('auth.title')).toBe('Sign in to Kanvas')
    expect(t('auth.signedInAs', { email: 'a@b.co' })).toBe('Signed in as a@b.co')
  })
  it('picks plural forms from count', () => {
    expect(t('dashboard.projectCount', { count: 1 })).toBe('1 project')
    expect(t('dashboard.projectCount', { count: 3 })).toBe('3 projects')
  })
  it('shows the key for unknown keys and leaves missing params alone', () => {
    expect(t('nope.nope' as StringKey)).toBe('nope.nope')
    expect(t('auth.signedInAs')).toBe('Signed in as {email}')
    expect(t('auth.signedInAs', { other: 1 })).toBe('Signed in as {email}')
  })
})

describe('locales', () => {
  it('switches language, falls back to English per key, and notifies', () => {
    registerLocale('id', { 'auth.title': 'Masuk ke Kanvas' })
    let calls = 0
    const off = subscribeLocale(() => calls++)
    setLocale('id')
    expect(t('auth.title')).toBe('Masuk ke Kanvas')
    expect(t('common.save')).toBe('Save')
    expect(calls).toBe(1)
    setLocale('id-ID')
    expect(getLocale()).toBe('id')
    setLocale('xx')
    expect(getLocale()).toBe('en')
    off()
  })
})

describe('robustness', () => {
  it('changes the snapshot when strings for the active language are added', () => {
    const before = getSnapshot()
    registerLocale('en', { 'common.save': 'Save it' })
    expect(getSnapshot()).not.toBe(before)
    expect(t('common.save')).toBe('Save it')
    registerLocale('en', { 'common.save': 'Save' })
  })
  it('changes the snapshot on a language switch', () => {
    registerLocale('id', {})
    const before = getSnapshot()
    setLocale('id')
    expect(getSnapshot()).not.toBe(before)
  })
  it('ignores keys that only exist on Object.prototype', () => {
    expect(t('constructor' as StringKey)).toBe('constructor')
    expect(t('toString' as StringKey, { count: 2 })).toBe('toString')
  })
})

describe('en', () => {
  it('has no empty strings and balanced plural pairs', () => {
    for (const [k, v] of Object.entries(en)) {
      expect(v.length, k).toBeGreaterThan(0)
      if (k.endsWith('_one')) expect(k.replace(/_one$/, '_other') in en, k).toBe(true)
    }
  })
})
