// Where the send that happens by itself (`auto_send.ts`) is put to work, if it is switched on:
// once for a board and its chat, and once for a chat with no canvas of its own, such as the sheet
// on Home, a workflow's or the stage's.

import { useEffect, useMemo, useState } from 'react'
import type { Editor } from 'tldraw'
import { AutoSend } from './auto_send'
import type { ChatProps } from './chat_pane'
import { use_features } from './features_data'
import type { TalkTake } from './talk_take'

// `board` is null while it opens, and undefined where there is none to wait for.
export function use_auto_send(
  session: string | null,
  board: AutoSend['board'] | undefined,
): AutoSend | null {
  const on = use_features()?.auto_send === true
  const [auto, auto_set] = useState<AutoSend | null>(null)
  useEffect(() => {
    if (!on || session === null || board === null) return

    const made = new AutoSend(session, board ?? null)
    auto_set(made)
    return () => {
      made.dispose()
      auto_set(null)
    }
  }, [on, session, board])
  return auto
}

export function use_auto_board(session: string, editor: Editor | null, take: TalkTake) {
  return use_auto_send(session, useMemo(() => editor && { editor, take }, [editor, take]))
}

type Chat = Pick<ChatProps, 'chat' | 'composer' | 'lane' | 'linked' | 'online'>

// What it is told of its chat: nothing goes where no agent is, nor while a message is on its way.
export function use_auto_chat(auto: AutoSend | null, props: Chat): void {
  const { chat, composer, lane, linked, online } = props
  useEffect(() => {
    if (auto === null) return

    const sends = linked && online && chat.crew.length > 0
    const free = sends && !composer.busy && composer.pending === null
    auto.chat = { free, agents: chat.agents, lane: lane ?? null, aside: composer.aside }
  })
}
