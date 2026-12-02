import { en, type Dictionary, type StringKey } from './en'

export type { Dictionary, StringKey } from './en'
export type Params = Record<string, string | number>

const dictionaries: Record<string, Dictionary> = { en }
let locale = 'en'
/** Bumped on every change to the active strings, so hooks re-render even when the language code stays the same. */
let revision = 0
const listeners = new Set<() => void>()

/** Add or extend a language. Missing keys fall back to English. */
export function registerLocale(code: string, dictionary: Dictionary): void {
  dictionaries[code] = { ...dictionaries[code], ...dictionary }
  if (code === locale) {
    revision++
    listeners.forEach((cb) => cb())
  }
}

export function getLocale(): string {
  return locale
}

/** Switches language; unknown codes fall back to the base language (`pt-BR` → `pt`) and then English. */
export function setLocale(code: string): void {
  const next = dictionaries[code] ? code : dictionaries[code.split('-')[0]] ? code.split('-')[0] : 'en'
  if (next === locale) return
  locale = next
  revision++
  listeners.forEach((cb) => cb())
}

/** Snapshot for `useSyncExternalStore`: changes whenever the language or the active strings change. */
export function getSnapshot(): string {
  return `${locale}:${revision}`
}

/** For `useSyncExternalStore`: re-render when the language or its strings change. */
export function subscribeLocale(cb: () => void): () => void {
  listeners.add(cb)
  return () => void listeners.delete(cb)
}

const own = (dict: object | undefined, key: string): string | undefined =>
  dict && Object.prototype.hasOwnProperty.call(dict, key) ? (dict as Record<string, string>)[key] : undefined

/** Own properties only, so a stray key like `constructor` can't reach Object.prototype. */
function lookup(key: string): string | undefined {
  return own(dictionaries[locale], key) ?? own(en, key)
}

const pluralRules = new Map<string, Intl.PluralRules>()
function pluralForm(count: number): string {
  let rules = pluralRules.get(locale)
  if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(locale)))
  return rules.select(count)
}

/**
 * Translate a key. `{name}` placeholders are filled from `params`.
 * With a numeric `count`, picks `key_one` / `key_other` (whatever the locale's plural rules call for).
 * An unknown key returns the key itself, so a typo is visible instead of blank.
 */
export function t(key: StringKey, params?: Params): string {
  let text: string | undefined
  if (typeof params?.count === 'number') {
    const form = pluralForm(params.count)
    text = lookup(`${key}_${form}`) ?? lookup(`${key}_other`)
  }
  text ??= lookup(key)
  if (text === undefined) return key
  return params ? text.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m)) : text
}
