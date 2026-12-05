/**
 * Presence helpers for the online list (U20-A). Pure, so unit-tested without a DOM.
 *
 * Presence comes from one board's channel (K6), so the list IS this board's
 * members — no board filter needed here.
 */
import type { PresenceInfo } from '../shared/realtime'

export type { PresenceInfo }

/** A role label shown in the avatar tooltip. Falls back to the raw string. */
const ROLE_LABEL: Record<string, string> = {
  student: 'Student',
  worker: 'Worker',
  other: 'Member',
}

/** Who to show in the top bar: you first, then the rest by display name. */
export function onlineList(members: PresenceInfo[], meUserId: string): PresenceInfo[] {
  return [...members].sort((a, b) => {
    if (a.userId === meUserId) return -1
    if (b.userId === meUserId) return 1
    return a.displayName.localeCompare(b.displayName)
  })
}

/** The teammates whose cursors we draw: everyone except me. */
export function cursorPeers(members: PresenceInfo[], meUserId: string): PresenceInfo[] {
  return members.filter((m) => m.userId !== meUserId)
}

/** Tooltip text for an avatar: "Ada Lovelace · Student". */
export function avatarTooltip(m: PresenceInfo, role?: string): string {
  const name = m.nickname ? `${m.displayName} (${m.nickname})` : m.displayName
  const r = role ? ROLE_LABEL[role] ?? role : undefined
  return r ? `${name} · ${r}` : name
}

/** First-letter fallback when a member has no avatar photo. */
export function initials(m: PresenceInfo): string {
  const src = m.nickname || m.displayName || '?'
  return src.trim().charAt(0).toUpperCase() || '?'
}
