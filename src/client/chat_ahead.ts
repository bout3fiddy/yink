// Another board's chat, read before the chat turns to it, so the list stands until there is
// something to show in its place: turned, the chat is never empty (DESIGN.md, motion rule 2).
// A computer slow to answer is not waited for long: the chat turns, and reads as it always did.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatResponse } from '../shared/board_chat'
import { chat_fetch } from './chat_delivery'
import { chat_pin_get } from './chat_pin'
import { signal_within } from './signal_within'
import { linked_read } from './use_linked'

export const ahead_wait_ms = 400

export type ChatAhead = {
  readonly session: string
  readonly chat: ChatResponse | null
  readonly linked: boolean | null
}

type Turn = (board: string, title: string, lane: string | null) => void

async function linked_ahead(session: string, gone: AbortSignal): Promise<boolean | null> {
  const response = await linked_read(session, gone)
  const status = response.ok ? await response.json() : null
  return status?.session === session && typeof status.linked === 'boolean' ? status.linked : null
}

export async function chat_ahead(session: string, gone: AbortSignal): Promise<ChatAhead> {
  const within = signal_within(ahead_wait_ms, gone)
  const [chat, linked] = await Promise.all([
    chat_fetch(session, null, within).catch(() => null),
    linked_ahead(session, within).catch(() => null),
  ])
  return { session, chat: chat === null || 'denied' in chat ? null : chat, linked }
}

// The turn to a chat, and what was read ahead of it. The last chat pressed is the one turned to;
// a chat closed, or turned by anything else meanwhile, stays where it is.
export function use_chat_ahead(session: string, open: boolean, turn: Turn) {
  const [ahead, ahead_set] = useState<ChatAhead | null>(null)
  const asking = useRef<AbortController | null>(null)
  useEffect(() => () => asking.current?.abort(), [session, open])
  const select = useCallback<Turn>(
    (board, title, lane) => {
      asking.current?.abort()

      if (board === session || !open) return turn(board, title, lane)

      const pinned = chat_pin_get()
      const gone = new AbortController()
      asking.current = gone
      void chat_ahead(board, gone.signal).then((read) => {
        if (gone.signal.aborted || chat_pin_get() !== pinned) return

        ahead_set(read)
        turn(board, title, lane)
      })
    },
    [session, open, turn],
  )
  return { ahead: ahead?.session === session ? ahead : null, select }
}
