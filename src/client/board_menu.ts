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

// Offers `items` for as long as the caller is mounted. The list must be memoised by its caller.
export function use_board_menu(items: readonly BoardMenuItem[]): void {
  const offer = useContext(BoardMenuContext)
  useEffect(() => {
    offer((current) => current.concat(items))
    return () => offer((current) => current.filter((item) => !items.includes(item)))
  }, [offer, items])
}
