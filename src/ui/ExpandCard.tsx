import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useT } from '../i18n/useT'
import { cssTransform, flipTransform, isEditableTarget, type Rect } from './expandMath'
import './expand-card.css'

const DURATION = 280
const prefersReducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/**
 * A card that grows from where it was (`from`, a screen rect) to a large centered panel, like Quick Look in
 * macOS, and shrinks back when closed. Space, Esc or a click outside close it; ← / → call `onPrev` / `onNext`
 * so a caller can step through neighbours. It's a native modal <dialog>, so focus stays inside and the page
 * behind is inert. With reduced motion it appears and disappears without the animation.
 */
export function ExpandCard({ from, label, children, onClose, onPrev, onNext, returnFocus }: {
  /** Where to grow from: the element's `getBoundingClientRect()`. */
  from: Rect | null
  /** Accessible name of the card. */
  label: string
  children: ReactNode
  onClose: () => void
  onPrev?: () => void
  onNext?: () => void
  /** Where focus goes when the card closes. Default: what had focus when it opened (which may be gone by then). */
  returnFocus?: () => HTMLElement | null
}) {
  const t = useT()
  const ref = useRef<HTMLDialogElement>(null)
  const closing = useRef(false)
  /** What had focus when the card opened, so keyboard users land back there. */
  const opener = useRef<HTMLElement | null>(null)

  const motion = useCallback((el: HTMLElement, forward: boolean) => {
    if (!from || prefersReducedMotion()) return null
    // Measure the card at rest: a running animation would make it measure its own scaled-down size.
    el.getAnimations().forEach((a) => a.cancel())
    const to = el.getBoundingClientRect()
    const flip = cssTransform(flipTransform(from, to))
    const frames = forward ? [{ transform: flip, opacity: 0.6 }, { transform: 'none', opacity: 1 }] : [{ transform: 'none', opacity: 1 }, { transform: flip, opacity: 0 }]
    const options: KeyframeAnimationOptions = { duration: DURATION, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'both' }
    try {
      el.animate([{ opacity: forward ? 0 : 1 }, { opacity: forward ? 1 : 0 }], { ...options, pseudoElement: '::backdrop' })
    } catch { /* older browsers: no backdrop fade */ }
    return el.animate(frames, options)
  }, [from])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    closing.current = false // a reopened card must be closable again
    if (!opener.current) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!el.open) el.showModal()
    el.focus()
    motion(el, true)
  }, [motion])

  const close = useCallback(() => {
    const el = ref.current
    if (!el || closing.current) return
    closing.current = true
    const finish = () => {
      el.close() // lets the browser restore focus as well
      const back = returnFocus?.() ?? opener.current
      opener.current = null
      if (back?.isConnected) back.focus() // belt and braces: the opener may have re-rendered
      onClose()
    }
    const anim = motion(el, false)
    if (anim) anim.finished.then(finish, finish)
    else finish()
  }, [motion, onClose, returnFocus])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return }
    // Where the user is typing, Space and the arrows belong to the field (a node card will hold editable text).
    if (isEditableTarget(e.target)) return
    if (e.key === ' ' && (e.target as HTMLElement).tagName === 'BUTTON') return // let a focused button use Space
    if (e.key === ' ') { e.preventDefault(); close() }
    else if (e.key === 'ArrowLeft' && onPrev) { e.preventDefault(); onPrev() }
    else if (e.key === 'ArrowRight' && onNext) { e.preventDefault(); onNext() }
  }

  return (
    <dialog
      ref={ref}
      className="expand-card"
      aria-label={label}
      tabIndex={-1}
      onCancel={(e) => { e.preventDefault(); close() }} // Esc goes through the closing animation
      onKeyDown={onKeyDown}
      onClick={(e) => e.target === ref.current && close()}
    >
      <button type="button" className="ui-icon-btn expand-close" aria-label={t('common.close')} onClick={close}>×</button>
      <div className="expand-body">{children}</div>
    </dialog>
  )
}
