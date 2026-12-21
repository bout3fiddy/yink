// Chats belong to the board, not a single page. Switching chats, pressing an agent, or turning
// pages never swaps the other out from under the person.

import { useEffect } from 'react'
import type { Editor } from 'tldraw'
import { assert } from '../shared/assert'
import type { WorkedItem } from '../shared/agent_pages'
import type { Joined } from '../shared/board_news'
import { on_lane_ask } from './agent_open'

type Linked = {
  session: string
  board: boolean
  editor: Editor | null
  items: readonly WorkedItem[] | null
  joined: Joined
  lane_set: (name: string) => void
}

// Choosing a chat (by hand or via on_lane_ask) switches only the chat lane and leaves the
// current page untouched.
export function use_chat_page({ session, board, lane_set }: Linked) {
  useEffect(() => {
    if (!board) return

    const asked = on_lane_ask((at, lane) => at === session && lane_set(lane))
    assert(typeof asked === 'function', 'lane ask listener is registered')
    return () => {
      asked()
    }
  }, [session, board, lane_set])

  return lane_set
}
