import type { Role } from '../shared/api'

/** What a role may do on a project in the UI. The server enforces the same rules; this only decides what to show. */
export type ProjectAction = 'view' | 'comment' | 'edit' | 'manage'

const RANK: Record<Role, number> = { viewer: 0, commenter: 1, editor: 2, owner: 3 }
const NEEDS: Record<ProjectAction, Role> = { view: 'viewer', comment: 'commenter', edit: 'editor', manage: 'owner' }

/** `edit` = change the board and project details. `manage` = sharing, archive, trash. */
export function can(role: Role, action: ProjectAction): boolean {
  return RANK[role] >= RANK[NEEDS[action]]
}

/** Roles an owner can hand out (ownership is not transferable yet). */
export const ASSIGNABLE_ROLES: Exclude<Role, 'owner'>[] = ['editor', 'commenter', 'viewer']

/**
 * Exam dates and deadlines are calendar days (`YYYY-MM-DD`): no time, no time zone. The date input
 * already speaks that format, so these never build a `Date`, which would shift the day outside UTC.
 */
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/

/** The `<input type="date">` value for a stored day. A full timestamp from older data keeps its first ten characters. */
export function dateInputValue(stored: string | undefined): string {
  const day = stored?.slice(0, 10) ?? ''
  return CALENDAR_DAY.test(day) ? day : ''
}

/** The calendar day to send for an input value, or undefined when the field is empty or not a day. */
export function toCalendarDate(value: string): string | undefined {
  return CALENDAR_DAY.test(value) ? value : undefined
}
