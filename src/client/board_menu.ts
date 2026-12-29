import { createContext, useContext, useEffect, type ReactNode } from 'react'

export type BoardMenuItem = {
  icon: ReactNode
  label: string
  run: () => void
  disabled: boolean
}

type Menu = readonly BoardMenuItem[]
export const BoardMenuContext = createContext<(update: (items: Menu) => Menu) => void>(() => {})

export function menu_offer(items: Menu) {
  const rows = items.map((item) => ({ ...item }))
  return {
    add: (current: Menu) => current.concat(rows),
    remove: (current: Menu) => current.filter((item) => !rows.includes(item)),
  }
}

export function use_board_menu(items: readonly BoardMenuItem[]): void {
  const offer = useContext(BoardMenuContext)
  useEffect(() => {
    const rows = menu_offer(items)
    offer(rows.add)
    return () => offer(rows.remove)
  }, [offer, items])
}
