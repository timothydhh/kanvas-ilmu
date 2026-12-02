/**
 * English strings: the source of truth. Keys are flat and dotted (`area.thing`).
 * Add a key here first; `t()` only accepts keys that exist in this file.
 *
 * Plurals: write `key_one` and `key_other` and call `t('key', { count })`.
 * Values: `{name}` is replaced from the params.
 */
export const en = {
  'common.cancel': 'Cancel',
  'common.save': 'Save',
  'common.delete': 'Delete',
  'common.close': 'Close',
  'common.loading': 'Loading…',
  'common.retry': 'Try again',
  'common.error.generic': 'Something went wrong. Please try again.',
  'common.error.offline': "You're offline. Check your connection and try again.",

  'auth.title': 'Sign in to Kanvas',
  'auth.subtitle': 'Map what you learn and plan on one canvas.',
  'auth.email.label': 'Email',
  'auth.email.placeholder': 'you@example.com',
  'auth.email.submit': 'Continue with email',
  'auth.email.invalid': 'Enter a valid email address.',
  'auth.email.sending': 'Sending…',
  'auth.checkEmail': 'Check {email} for your sign-in link.',
  'auth.google': 'Continue with Google',
  'auth.or': 'or',
  'auth.signOut': 'Sign out',
  'auth.error.unauthorized': 'That sign-in did not work. Please try again.',
  'auth.signedInAs': 'Signed in as {email}',

  'save.saved': 'Saved',
  'save.saving': 'Saving…',
  'save.offline': 'Offline: changes will sync when you reconnect',
  'save.error': "Couldn't save. Retrying…",

  'dashboard.projectCount_one': '{count} project',
  'dashboard.projectCount_other': '{count} projects',
} as const

type RawKey = keyof typeof en
/** Keys you pass to `t()`: plural pairs appear once, without the `_one`/`_other` suffix. */
export type StringKey = RawKey extends infer K ? (K extends `${infer B}_one` | `${infer B}_other` ? B : K) : never
export type Dictionary = Partial<Record<RawKey, string>>
