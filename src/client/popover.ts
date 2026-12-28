// A small panel opened from a control: a press anywhere else, or Escape, puts it away.

import { useEffect, type RefObject } from 'react'

// `root` holds the control and its panel. `close` puts it away where the person pressed;
// `finish` also puts the keyboard back. `gone` ends what the panel had under way.
export function use_popover(
  open: boolean,
  root: RefObject<HTMLElement>,
  { close, finish, gone }: { close: () => void; finish: () => void; gone?: () => void },
) {
  useEffect(() => {
    if (!open) return

    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return

      e.preventDefault()
      e.stopPropagation()
      finish()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
      gone?.()
    }
  }, [open])
}
