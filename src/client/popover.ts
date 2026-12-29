import { useEffect, type RefObject } from 'react'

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
