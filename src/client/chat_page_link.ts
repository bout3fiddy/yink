// Chats belong to the board, not a single page. Switching chats or turning pages by hand
// never swaps the other out from under the person. An agent explicitly pressed on Board Home
// (on_lane_ask) still opens its chat and brings its last worked page to the front.

import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { Editor, TLPageId } from 'tldraw'
import { assert } from '../shared/assert'
import { chat_page, work_places, type WorkedItem } from '../shared/agent_pages'
import { lane_chat, type Joined } from '../shared/board_news'
import { on_lane_ask } from './agent_open'
import { follow_page_turned } from './follow_bindings'

type Linked = {
  session: string
  board: boolean
  editor: Editor | null
  items: readonly WorkedItem[] | null
  joined: Joined
  lane_set: (name: string) => void
}

// The chat chosen by hand stays on the current page; an explicit agent press (on_lane_ask)
// also turns to the page that agent last worked on.
export function use_chat_page({ session, board, editor, items, joined, lane_set }: Linked) {
  const places = useMemo(() => work_places(items ?? [], joined), [items, joined])
  const now = useRef({ places, joined, editor })
  now.current = { places, joined, editor }

  const lane_open_with_page = useCallback(
    (name: string) => {
      lane_set(name)
      const { places: worked, joined: here, editor: shown } = now.current

      if (!board || shown === null) return

      const pages = new Set<string>(shown.getPages().map((page) => page.id))
      const page = chat_page(worked, lane_chat(here, name), pages)

      if (page === null || page === shown.getCurrentPageId()) return

      void import('./page_front').then(({ page_front }) => {
        page_front(shown, page as TLPageId)
        follow_page_turned(session, shown)
      })
    },
    [session, board, lane_set],
  )

  useEffect(() => {
    if (!board) return

    const asked = on_lane_ask((at, lane) => at === session && lane_open_with_page(lane))
    assert(typeof asked === 'function', 'lane ask listener is registered')
    return () => {
      asked()
    }
  }, [session, board, lane_open_with_page])

  return lane_set
}
