import { isApiError } from '../shared/api'
import type { StringKey } from '../i18n'

/** A translatable message for any failed API call. */
export function apiErrorKey(e: unknown): StringKey {
  if (isApiError(e)) {
    if (e.code === 'offline') return 'common.error.offline'
    if (e.code === 'forbidden') return 'common.error.forbidden'
    if (e.code === 'not_found') return 'common.error.notFound'
  }
  return 'common.error.generic'
}
