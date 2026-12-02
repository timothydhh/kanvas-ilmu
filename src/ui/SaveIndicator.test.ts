import { describe, expect, it } from 'vitest'
import { t } from '../i18n'
import type { SaveStatus } from '../shared/api'
import { announcement, SAVE_LABEL } from './SaveIndicator'

describe('SAVE_LABEL', () => {
  it('has an English string for every status', () => {
    for (const s of ['saved', 'saving', 'offline', 'error'] as SaveStatus[]) expect(t(SAVE_LABEL[s])).not.toBe(SAVE_LABEL[s])
  })
})

describe('announcement', () => {
  it('stays quiet for the saving/saved flicker of normal editing', () => {
    expect(announcement('saved', 'saving')).toBeNull()
    expect(announcement('saving', 'saved')).toBeNull()
    expect(announcement('saved', 'saved')).toBeNull()
  })
  it('announces offline and errors', () => {
    expect(announcement('saved', 'offline')).toBe('offline')
    expect(announcement('saving', 'error')).toBe('error')
  })
  it('announces recovery to saved, but not the saving step on the way', () => {
    expect(announcement('offline', 'saving')).toBeNull()
    expect(announcement('error', 'saved')).toBe('saved')
    expect(announcement('offline', 'saved')).toBe('saved')
  })
})
