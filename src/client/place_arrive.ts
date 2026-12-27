import { useEffect } from 'react'
import type { Editor, TLPageId } from 'tldraw'
import { assert } from '../shared/assert'
import { arrival_watch, board_loading } from './board_loading'
import type { Place } from './place_context'
import { place_go } from './place_go'
import { drawing_fit } from './tool_strip'

// A place pressed where its board is not on screen, in an answer opened from Home or a project's
// page, or in a chat beside another board: it is carried to its board's page, which goes there
// once the drawing has arrived. So is the page of an ask opened in chat from there.
type Carried = { readonly board: string } & (
  | { readonly place: Place }
  | { readonly page: string; readonly fit: boolean }
)
let carried: Carried | null = null

export function place_carry(board: string, place: Place): void {
  assert(board.length > 0 && place.ids.length > 0, 'a place carried names its board and shapes')
  carried = { board, place }
}

// The page an ask was worked on, or none: then the board opens as this device left it, and
// nothing carried for an earlier press is left to move it. `fit`: the drawing is what was asked
// for, so it is brought into view even where its page is already in front.
export function page_carry(board: string, page: string | null, fit = false): void {
  assert(board.length > 0, 'a page carried names its board')
  carried = page === null ? null : { board, page, fit }
}

export function use_place_arrive(
  board: string,
  editor: Editor | null,
  arrived: (editor: Editor) => void,
  lost: () => void,
): void {
  useEffect(() => {
    if (editor === null || carried === null || carried.board !== board) return

    const loading = board_loading(editor.store)
    return arrival_watch(() => loading?.whole.get() !== false, () => {
      const target = carried
      if (target === null || target.board !== board) return
      carried = null

      if ('place' in target) {
        if (place_go(editor, target.place)) arrived(editor)
        else lost()
        return
      }

      // A page since deleted, or already in front, leaves this screen's view as it is.
      const page = target.page as TLPageId
      if (editor.getPage(page) === undefined) return
      if (page === editor.getCurrentPageId()) {
        if (target.fit) drawing_fit(editor)
        return
      }

      editor.setCurrentPage(page)
      drawing_fit(editor)
      arrived(editor)
    })
    // Once for each editor: the two callbacks are the page's, and change as it draws.
  }, [board, editor])
}
