// The board's own menu: actions the board on screen offers, beside Rename and Delete in the
// list of boards.

import { createContext, useContext, useEffect, type ReactNode } from 'react'

// A row of the menu is an icon and a word, the word the sheet it opens is called by.
export type BoardMenuItem = {
  icon: ReactNode
  label: string
  run: () => void
  disabled: boolean
}

type Menu = readonly BoardMenuItem[]
export const BoardMenuContext = createContext<(update: (items: Menu) => Menu) => void>(() => {})

// Two features may offer the same action. Each mount withdraws exactly its own rows.
export function menu_offer(items: Menu) {
  const rows = items.map((item) => ({ ...item }))
  return {
    add: (current: Menu) => current.concat(rows),
    remove: (current: Menu) => current.filter((item) => !rows.includes(item)),
  }
}

// Offers `items` for as long as the caller is mounted. The list must be memoised by its caller.
export function use_board_menu(items: readonly BoardMenuItem[]): void {
  const offer = useContext(BoardMenuContext)
  useEffect(() => {
    const rows = menu_offer(items)
    offer(rows.add)
    return () => offer(rows.remove)
  }, [offer, items])
}
