import { en, type Dictionary, type StringKey } from './en'

export type { Dictionary, StringKey } from './en'
export type Params = Record<string, string | number>

const dictionaries: Record<string, Dictionary> = { en }
let locale = 'en'
const listeners = new Set<() => void>()

/** Add or extend a language. Missing keys fall back to English. */
export function registerLocale(code: string, dictionary: Dictionary): void {
  dictionaries[code] = { ...dictionaries[code], ...dictionary }
  if (code === locale) listeners.forEach((cb) => cb())
}

export function getLocale(): string {
  return locale
}

/** Switches language; unknown codes fall back to the base language (`pt-BR` → `pt`) and then English. */
export function setLocale(code: string): void {
  const next = dictionaries[code] ? code : dictionaries[code.split('-')[0]] ? code.split('-')[0] : 'en'
  if (next === locale) return
  locale = next
  listeners.forEach((cb) => cb())
}

/** For `useSyncExternalStore`: re-render when the language or its strings change. */
export function subscribeLocale(cb: () => void): () => void {
  listeners.add(cb)
  return () => void listeners.delete(cb)
}

function lookup(key: string): string | undefined {
  return dictionaries[locale]?.[key as keyof Dictionary] ?? en[key as keyof typeof en]
}

/**
 * Translate a key. `{name}` placeholders are filled from `params`.
 * With a numeric `count`, picks `key_one` / `key_other` (whatever the locale's plural rules call for).
 * An unknown key returns the key itself, so a typo is visible instead of blank.
 */
export function t(key: StringKey, params?: Params): string {
  let text: string | undefined
  if (typeof params?.count === 'number') {
    const form = new Intl.PluralRules(locale).select(params.count)
    text = lookup(`${key}_${form}`) ?? lookup(`${key}_other`)
  }
  text ??= lookup(key)
  if (text === undefined) return key
  return params ? text.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m)) : text
}
