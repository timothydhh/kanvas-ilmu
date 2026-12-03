import { useEffect, useRef } from 'react'

/**
 * A one-line text field that replaces a title while it is edited. Enter or blur
 * commits, Esc cancels. It keeps pointer and key events to itself so typing
 * doesn't drag the node, pan the camera, or trigger canvas shortcuts.
 */
export function InlineEdit({ initial, label, maxLength = 200, onCommit, onCancel }: {
  initial: string
  label: string
  maxLength?: number
  onCommit: (value: string) => void
  onCancel: () => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const finish = (commit: boolean) => {
    if (done.current) return
    done.current = true
    if (commit) onCommit(ref.current?.value ?? initial)
    else onCancel()
  }
  return (
    <input
      ref={ref}
      className="inline-edit"
      aria-label={label}
      defaultValue={initial}
      maxLength={maxLength}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') finish(true)
        else if (e.key === 'Escape') finish(false)
      }}
      onBlur={() => finish(true)}
    />
  )
}
