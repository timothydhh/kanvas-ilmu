import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { nextEnabled, placeMenu } from './contextMenuPlacement'
import './context-menu.css'

export interface MenuItem {
  id: string
  label: string
  onSelect: () => void
  /** Red, for destructive actions. */
  danger?: boolean
  disabled?: boolean
  /** A hint shown on the right, e.g. "Del". Display only. */
  shortcut?: string
  /** A divider line above this item. */
  separatorBefore?: boolean
}

/**
 * A right-click menu: opens at the pointer, stays inside the window, arrow keys / Home / End / Enter / Esc,
 * closes on outside click, scroll or resize. Reusable anywhere (dashboard, canvas nodes).
 */
export function ContextMenu({ x, y, items, label, onClose }: { x: number; y: number; items: MenuItem[]; label: string; onClose: () => void }) {
  const ref = useRef<HTMLUListElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  const [active, setActive] = useState(() => nextEnabled(items.map((i) => !!i.disabled), -1, 1))
  const disabled = items.map((i) => !!i.disabled)

  useLayoutEffect(() => {
    const el = ref.current
    if (el) setPos(placeMenu(x, y, el.offsetWidth, el.offsetHeight, window.innerWidth, window.innerHeight))
  }, [x, y, items.length])

  useEffect(() => {
    ref.current?.focus()
    const outside = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    const close = () => onClose()
    document.addEventListener('mousedown', outside, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('mousedown', outside, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [onClose])

  const choose = (item: MenuItem) => {
    if (item.disabled) return
    onClose()
    item.onSelect()
  }
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => nextEnabled(disabled, a, 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => nextEnabled(disabled, a, -1)) }
    else if (e.key === 'Home') { e.preventDefault(); setActive(nextEnabled(disabled, -1, 1)) }
    else if (e.key === 'End') { e.preventDefault(); setActive(nextEnabled(disabled, 0, -1)) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (items[active]) choose(items[active]) }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); onClose() }
  }

  return (
    <ul ref={ref} className="ctx-menu" role="menu" aria-label={label} tabIndex={-1} style={{ left: pos.left, top: pos.top }} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}>
      {items.map((item, i) => (
        <li key={item.id} role="none" className={item.separatorBefore ? 'sep' : undefined}>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={item.disabled}
            className={`${item.danger ? 'danger' : ''}${i === active ? ' on' : ''}`}
            onMouseEnter={() => !item.disabled && setActive(i)}
            onClick={() => choose(item)}
          >
            <span>{item.label}</span>
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
          </button>
        </li>
      ))}
    </ul>
  )
}

export interface OpenMenu<T> {
  x: number
  y: number
  target: T
}

/**
 * State for one context menu. `onContextMenu(target)` is the handler to put on an element: it opens the
 * menu at the pointer. The keyboard route (the Menu key or Shift+F10) opens it at the element's corner.
 */
export function useContextMenu<T>() {
  const [menu, setMenu] = useState<OpenMenu<T> | null>(null)
  const close = useCallback(() => setMenu(null), [])
  const onContextMenu = useCallback((target: T) => (e: ReactMouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setMenu({ x: e.clientX, y: e.clientY, target })
  }, [])
  const onKeyDown = useCallback((target: T) => (e: ReactKeyboardEvent) => {
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault()
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
      setMenu({ x: r.left + 16, y: r.top + 16, target })
    }
  }, [])
  return { menu, close, onContextMenu, onKeyDown }
}
