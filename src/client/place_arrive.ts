import { useEffect } from 'react'
import type { Editor, TLPageId } from 'tldraw'
import { assert } from '../shared/assert'
import { arrival_watch, board_loading } from './board_loading'
import type { Place } from './place_context'
import { place_go } from './place_go'
import { drawing_fit } from './tool_strip'

type Carried = { readonly board: string } & (
  | { readonly place: Place }
  | { readonly page: string; readonly fit: boolean }
)
let carried: Carried | null = null

export function place_carry(board: string, place: Place): void {
  assert(board.length > 0 && place.ids.length > 0, 'a place carried names its board and shapes')
  carried = { board, place }
}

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
  }, [board, editor])
}
