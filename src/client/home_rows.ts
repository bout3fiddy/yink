// What the rows of Home share: how a row opens its board or goes to a place.

import type { MouseEvent } from 'react'
import { board_draw_path } from '../shared/board_session'
import { place_path, type Place } from './home_place'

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

// A row that goes to a place on no board: a project's page.
export const goes = (to: Place, onGo: (to: Place) => void) =>
  link(place_path(to, ''), () => onGo(to))
