import { useEffect } from 'react'
import type { Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { arrival_watch, board_loading } from './board_loading'
import { place_go, type Place } from './place_go'

// A place pressed where there is no canvas, in an answer opened from Home or a project's page:
// it is carried to its board's page, which goes there once the drawing has arrived.
let carried: { readonly board: string; readonly place: Place } | null = null

export function place_carry(board: string, place: Place): void {
  assert(board.length > 0 && place.ids.length > 0, 'a place carried names its board and shapes')
  carried = { board, place }
}

export function use_place_arrive(
  board: string,
  editor: Editor | null,
  arrived: (editor: Editor) => void,
  lost: () => void,
): void {
  useEffect(() => {
    if (editor === null || carried === null || carried.board !== board) return

    const target = carried
    const loading = board_loading(editor.store)
    return arrival_watch(() => loading?.whole.get() !== false, () => {
      if (carried !== target) return
      carried = null

      if (place_go(editor, target.place)) arrived(editor)
      else lost()
    })
    // Once for each editor: the two callbacks are the page's, and change as it draws.
  }, [board, editor])
}
