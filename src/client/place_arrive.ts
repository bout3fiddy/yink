import { useEffect } from 'react'
import { react, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { board_loading } from './board_store'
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

    const { place } = carried
    const loading = board_loading(editor.store)
    let done = false
    let gone = false
    const stop = react('place arrive', () => {
      if (done || loading?.whole.get() === false) return

      done = true
      // Outside the watch, and after whatever else turns the page as the board opens.
      queueMicrotask(() => {
        if (gone) return

        carried = null

        if (place_go(editor, place)) arrived(editor)
        else lost()
      })
    })
    return () => {
      gone = true
      stop()
    }
    // Once for each editor: the two callbacks are the page's, and change as it draws.
  }, [board, editor])
}
