import { useEffect, useMemo, useState } from 'react'
import type { Editor } from 'tldraw'
import { time_real } from '../shared/time'
import type { CropDraft } from '../shared/chat_crop'
import type { AutoSend } from './auto_send'
import { chat_rooms, lane_chat, reads_none, room_open } from './chat_lanes'
import { chat_scope, type ChatScope } from './chat_scope'
import { thread_entries } from './chat_thread'
import type { ChatProps } from './chat_pane'
import { use_features } from './features_data'
import type { TalkTake } from './talk_take'

export function use_chat_scope(session: string | null): ChatScope | null {
  const [held, held_set] = useState<{ readonly session: string; readonly scope: ChatScope } | null>(
    null,
  )
  useEffect(() => {
    if (session === null) return

    const scope = chat_scope(session, time_real)
    held_set({ session, scope })
    return () => {
      scope.close()
      held_set(null)
    }
  }, [session])
  return held !== null && held.session === session ? held.scope : null
}

export function use_auto_send(
  scope: ChatScope | null,
  board: AutoSend['board'] | undefined,
): AutoSend | null {
  const on = use_features()?.auto_send === true
  const [held, held_set] = useState<{ readonly scope: ChatScope; readonly auto: AutoSend } | null>(
    null,
  )
  useEffect(() => {
    if (!on || scope === null || board === null) return

    const auto = scope.auto_send(board ?? null)
    held_set({ scope, auto })
    return () => {
      auto.dispose()
      held_set(null)
    }
  }, [on, scope, board])
  return on && held !== null && held.scope === scope ? held.auto : null
}

export function use_auto_board(scope: ChatScope | null, editor: Editor | null, take: TalkTake) {
  return use_auto_send(scope, useMemo(() => editor && { editor, take }, [editor, take]))
}

type Chat = Pick<ChatProps, 'chat' | 'composer' | 'lane' | 'linked' | 'online' | 'joined'>

export function use_auto_chat(auto: AutoSend | null, props: Chat): void {
  const { chat, composer, lane, linked, online, joined } = props
  const room = useMemo(
    () =>
      composer.at === undefined
        ? room_open(
            chat_rooms(
              thread_entries(chat.items ?? [], [], null, chat.messages, joined, chat.asked),
              joined,
              reads_none,
            ),
            lane,
          )
        : null,
    [composer.at, lane, chat, joined],
  )
  useEffect(() => {
    if (auto === null) return

    const sends = linked && online && chat.crew.length > 0
    const free = sends && !composer.busy && composer.pending === null
    const voice_go = (picture: CropDraft | undefined) => {
      if (picture) composer.picture_add(picture)
      composer.send()
    }
    const waiting = composer.voice
    const voice = waiting && !waiting.raw ? voice_go : null
    auto.chat = {
      free,
      agents: chat.agents,
      lane: lane ?? null,
      aside: composer.aside,
      voice,
      chat_id: composer.at ?? (room === null ? null : lane_chat(joined, room.lane)),
      ...(waiting ? { voice_key: waiting.audio } : {}),
    }
  })
}
