// The board's chat and the page in front keep to one agent (shared/agent_pages.ts). Switching
// the chat to an agent turns the canvas to the page it last worked on; turning to a page by hand
// switches the chat to the agent that worked there last, and a page no agent has touched leaves
// the chat as it is. An agent pressed on the board's home does both. Only the board's own chat
// does this: a sheet's chat is kept to its ask or workflow and turns nothing.

import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { Editor, TLPageId } from 'tldraw'
import { assert } from '../shared/assert'
import { chat_page, page_chat, work_places, type WorkedItem } from '../shared/agent_pages'
import { lane_chat, lane_named, type Joined } from '../shared/board_news'
import { on_lane_ask, on_page_turned } from './agent_open'
import { follow_page_turned } from './follow_bindings'

type Linked = {
  session: string
  board: boolean
  editor: Editor | null
  items: readonly WorkedItem[] | null
  joined: Joined
  lane_set: (name: string) => void
}

// The chat chosen by hand, which turns the page with it.
export function use_chat_page({ session, board, editor, items, joined, lane_set }: Linked) {
  const places = useMemo(() => work_places(items ?? [], joined), [items, joined])
  const now = useRef({ places, joined, editor })
  now.current = { places, joined, editor }

  const lane_choose = useCallback(
    (name: string) => {
      lane_set(name)
      const { places: worked, joined: here, editor: shown } = now.current

      if (!board || shown === null) return

      const pages = new Set<string>(shown.getPages().map((page) => page.id))
      const page = chat_page(worked, lane_chat(here, name), pages)

      if (page === null || page === shown.getCurrentPageId()) return

      // Home's chat comes before the canvas (home_first.test.ts): the turn is fetched with it,
      // there already whenever a board is shown.
      void import('./page_front').then(({ page_front }) => {
        page_front(shown, page as TLPageId)
        follow_page_turned(session, shown)
      })
    },
    [session, board, lane_set],
  )

  useEffect(() => {
    if (!board) return

    const asked = on_lane_ask((at, lane) => at === session && lane_choose(lane))
    const turned = on_page_turned((at, page) => {
      const chat = at === session ? page_chat(now.current.places, page) : null

      if (chat !== null) lane_set(lane_named(now.current.joined, chat))
    })
    assert(typeof asked === 'function' && typeof turned === 'function', 'both are heard')
    return () => {
      asked()
      turned()
    }
  }, [session, board, lane_choose, lane_set])
  return lane_choose
}
