import { describe, expect, it } from 'vitest'
import { t } from '../i18n'
import type { SaveStatus } from '../shared/api'
import { announce, SAVE_LABEL } from './SaveIndicator'

describe('SAVE_LABEL', () => {
  it('has an English string for every status', () => {
    for (const s of ['saved', 'saving', 'offline', 'error'] as SaveStatus[]) expect(t(SAVE_LABEL[s])).not.toBe(SAVE_LABEL[s])
  })
})

/** Replays a sequence of statuses exactly as the component's effect does, and returns what was spoken. */
const heard = (...sequence: SaveStatus[]): SaveStatus[] => {
  let problem = false
  const out: SaveStatus[] = []
  for (const status of sequence) {
    const next = announce(problem, status)
    problem = next.problem
    if (next.say) out.push(next.say)
  }
  return out
}

describe('announce', () => {
  it('stays quiet for the saving/saved flicker of normal editing', () => {
    expect(heard('saved', 'saving', 'saved', 'saving', 'saved')).toEqual([])
  })
  it('announces offline and errors', () => {
    expect(heard('saved', 'offline')).toEqual(['offline'])
    expect(heard('saved', 'saving', 'error')).toEqual(['error'])
  })
  it('announces recovery even though it passes through saving (the real sequences)', () => {
    expect(heard('saved', 'offline', 'saving', 'saved')).toEqual(['offline', 'saved'])
    expect(heard('saved', 'saving', 'error', 'saving', 'saved')).toEqual(['error', 'saved'])
  })
  it('announces recovery only once, then goes quiet again', () => {
    expect(heard('offline', 'saving', 'saved', 'saving', 'saved')).toEqual(['offline', 'saved'])
  })
  it('announces each new problem, and a retry that fails again', () => {
    expect(heard('error', 'saving', 'error', 'saving', 'saved')).toEqual(['error', 'error', 'saved'])
    expect(heard('offline', 'error')).toEqual(['offline', 'error'])
  })
})
