import { useContext } from 'react'
import { Button } from './button'
import { RailOpenContext } from './home_place'
import { icon_boards } from './icons'
import { BoardsWaiting, boards_label } from './session_rail'
import './home_page.css'

export function BoardsOpen({ wide = false }: { wide?: boolean }) {
  const opener = useContext(RailOpenContext)

  if (opener === null || (wide && opener.narrow)) return null

  return (
    <Button
      kind="disc"
      ref={opener.toggle}
      className="home__boards"
      aria-label={boards_label(opener.waiting)}
      title="Boards"
      aria-expanded={opener.open}
      aria-controls={opener.rail}
      onClick={opener.onOpen}
    >
      {icon_boards}
      <BoardsWaiting count={opener.waiting} />
    </Button>
  )
}
