import { describe, expect, it } from 'vitest'
import { t } from '../i18n'
import type { SaveStatus } from '../shared/api'
import { SAVE_LABEL } from './SaveIndicator'

describe('SAVE_LABEL', () => {
  it('has an English string for every status', () => {
    for (const s of ['saved', 'saving', 'offline', 'error'] as SaveStatus[]) expect(t(SAVE_LABEL[s])).not.toBe(SAVE_LABEL[s])
  })
})
