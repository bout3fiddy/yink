// How a project's board rows open their boards.

import type { MouseEvent } from 'react'
import { board_draw_path } from '../shared/board_session'

// A link a plain click follows here, and a modifier click in a tab of its own, as in the list.
function link(href: string, go: () => void) {
  return {
    href,
    draggable: false,
    onClick: (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

      if (event.altKey) return

      event.preventDefault()
      go()
    },
  }
}

// A row that opens a board.
export const opens = (id: string, onChoose: (id: string) => void) =>
  link(board_draw_path(id), () => onChoose(id))
