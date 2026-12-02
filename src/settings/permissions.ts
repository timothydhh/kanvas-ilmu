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

/** `<input type="date">` value (local day) from an ISO timestamp. */
export function dateInputValue(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** ISO timestamp at local midnight for a `<input type="date">` value. */
export function isoFromDateInput(value: string): string {
  return new Date(`${value}T00:00:00`).toISOString()
}
