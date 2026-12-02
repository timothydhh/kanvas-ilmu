import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Role } from '../shared/api'
import { can, dateInputValue, toCalendarDate } from './permissions'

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

describe('calendar dates', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  // A database `date` column keeps the UTC day of whatever it is sent. So what we send must already be the day.
  it.each(['UTC', 'Asia/Jakarta', 'America/New_York', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'])('round-trips the picked day in %s', (tz) => {
    vi.stubEnv('TZ', tz)
    const sent = toCalendarDate('2026-12-10')
    expect(sent).toBe('2026-12-10')
    const stored = new Date(`${sent}T00:00:00Z`).toISOString().slice(0, 10) // what the server keeps
    expect(dateInputValue(stored)).toBe('2026-12-10')
    expect(dateInputValue(sent)).toBe('2026-12-10')
  })
  it('accepts only YYYY-MM-DD', () => {
    expect(toCalendarDate('')).toBeUndefined()
    expect(toCalendarDate('2026-12-10T00:00:00Z')).toBeUndefined()
    expect(toCalendarDate('10/12/2026')).toBeUndefined()
  })
  it('shows older timestamp data by its first ten characters, and ignores junk', () => {
    expect(dateInputValue('2026-12-10T00:00:00.000Z')).toBe('2026-12-10')
    expect(dateInputValue(undefined)).toBe('')
    expect(dateInputValue('not a date')).toBe('')
  })
})
