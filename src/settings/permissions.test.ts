import { describe, expect, it } from 'vitest'
import type { Role } from '../shared/api'
import { can, dateInputValue, isoFromDateInput } from './permissions'

describe('can', () => {
  const table: Record<Role, [boolean, boolean, boolean, boolean]> = {
    viewer: [true, false, false, false],
    commenter: [true, true, false, false],
    editor: [true, true, true, false],
    owner: [true, true, true, true],
  }
  it.each(Object.entries(table))('%s', (role, [view, comment, edit, manage]) => {
    expect([can(role as Role, 'view'), can(role as Role, 'comment'), can(role as Role, 'edit'), can(role as Role, 'manage')]).toEqual([view, comment, edit, manage])
  })
})

describe('dates', () => {
  it('round-trips a local day', () => {
    expect(dateInputValue(isoFromDateInput('2027-03-09'))).toBe('2027-03-09')
  })
  it('handles missing and bad values', () => {
    expect(dateInputValue(undefined)).toBe('')
    expect(dateInputValue('not a date')).toBe('')
  })
})
