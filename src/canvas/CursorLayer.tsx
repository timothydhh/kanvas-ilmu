/**
 * Live teammate cursors (U20-A). Rendered INSIDE the world div, so each cursor
 * rides the camera transform in world coordinates automatically.
 *
 * Positions update at most ~20/s over the channel; we ease each cursor toward
 * its latest target every animation frame and write `transform` straight to the
 * cursor's own DOM node — NO React re-render per frame (same rule as the camera
 * loop in useCanvasCamera). React only re-renders when the SET of peers changes.
 */
import { useEffect, useRef } from 'react'
import type { PresenceInfo } from '../shared/realtime'
import { atTarget, cursorTransform, easeToward, type Vec } from './cursorInterp'

export interface PeerCursor {
  member: PresenceInfo
  /** Latest reported position in board coordinates, or null when the cursor left. */
  target: Vec | null
}

export function CursorLayer({ cursors }: { cursors: PeerCursor[] }) {
  // Keep the live targets and the eased positions in refs so the RAF loop reads
  // the latest without re-subscribing or re-rendering.
  const nodes = useRef(new Map<string, HTMLDivElement>())
  const pos = useRef(new Map<string, Vec>())
  const targets = useRef(new Map<string, Vec | null>())

  // Refresh targets whenever the prop changes (the only React update here).
  targets.current = new Map(cursors.map((c) => [c.member.userId, c.target]))

  useEffect(() => {
    let raf = 0
    let last = performance.now()
    const loop = (now: number) => {
      const dt = Math.min(64, now - last)
      last = now
      for (const [id, node] of nodes.current) {
        const target = targets.current.get(id)
        if (!target) {
          node.style.opacity = '0'
          continue
        }
        node.style.opacity = '1'
        const current = pos.current.get(id) ?? target
        const next = atTarget(current, target) ? target : easeToward(current, target, dt)
        pos.current.set(id, next)
        node.style.transform = cursorTransform(next)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <div className="cursor-layer" aria-hidden>
      {cursors.map(({ member }) => (
        <div
          key={member.userId}
          className="peer-cursor"
          ref={(el) => {
            if (el) nodes.current.set(member.userId, el)
            else nodes.current.delete(member.userId)
          }}
          style={{ ['--peer-color' as string]: member.color }}
        >
          <span className="peer-pointer" />
          <span className="peer-tag">
            {member.avatarUrl ? (
              <img className="peer-photo" src={member.avatarUrl} alt="" />
            ) : (
              <span className="peer-photo peer-photo-fallback">{(member.nickname || member.displayName || '?').charAt(0).toUpperCase()}</span>
            )}
            <span className="peer-name">{member.nickname || member.displayName}</span>
          </span>
        </div>
      ))}
    </div>
  )
}
