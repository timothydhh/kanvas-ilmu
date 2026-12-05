/**
 * Top-bar "who's online" strip (U20-A). Shows an avatar per member on the board,
 * you first, with a name+role tooltip. Clicking an avatar flies the camera to
 * that person's cursor (when we have one).
 */
import { avatarTooltip, initials, type PresenceInfo } from './presence'

export interface OnlineAvatarsProps {
  members: PresenceInfo[]
  meUserId: string
  /** Role per userId, for the tooltip (from K5 profiles; optional under the mock). */
  roles?: Record<string, string>
  /** Latest cursor position per userId, in board coordinates; used by click-to-fly. */
  cursors?: Record<string, { x: number; y: number } | undefined>
  onFlyTo?: (userId: string) => void
}

export function OnlineAvatars({ members, meUserId, roles, cursors, onFlyTo }: OnlineAvatarsProps) {
  if (!members.length) return null
  return (
    <div className="online-avatars panel" role="list" aria-label="People on this board">
      {members.map((m) => {
        const isMe = m.userId === meUserId
        const canFly = !isMe && !!cursors?.[m.userId] && !!onFlyTo
        return (
          <button
            key={m.userId}
            type="button"
            role="listitem"
            className={`avatar${isMe ? ' is-me' : ''}`}
            style={{ ['--avatar-color' as string]: m.color }}
            title={avatarTooltip(m, roles?.[m.userId])}
            aria-label={avatarTooltip(m, roles?.[m.userId])}
            disabled={!canFly}
            onClick={canFly ? () => onFlyTo!(m.userId) : undefined}
          >
            {m.avatarUrl ? (
              <img src={m.avatarUrl} alt="" />
            ) : (
              <span className="avatar-fallback">{initials(m)}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}
