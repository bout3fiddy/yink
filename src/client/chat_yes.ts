// The questions an answer ends with (shared/answer_yes.ts), as the chat stands: which answer
// still waits for the person's thumbs, what each earlier one was told, and which of the
// person's messages were only thumbs, so they are shown filled where they were pressed and not
// said again. Worked out from the thread each time; only thumbs not yet sent are kept, on this
// device, until Send or the person's next words take them along.

import { useSyncExternalStore } from 'react'
import { assert } from '../shared/assert'
import {
  answer_yes,
  yes_picks_none,
  yes_picks_valid,
  yes_replied,
  yes_reply,
  type YesAsk,
  type YesPicks,
} from '../shared/answer_yes'
import {
  drawn_asks, drawn_replied, type DrawnAsk, type DrawnReplied,
} from '../shared/drawn_asks'
import type { AgentMessage, AskedItem, ChatItem } from '../shared/board_chat'
import {
  chat_named,
  chat_rooms,
  lane_entries,
  lane_words,
  reads_none,
  room_open,
  type Joined,
} from './chat_lanes'
import {
  receipt_trouble,
  thread_entries,
  type Answer,
  type Entry,
  type Local,
  type Mine,
} from './chat_thread'

export type YesOpen = {
  readonly key: string
  readonly asks: readonly YesAsk[]

  // Asked by a visual in the answer, which shows its own questions and what they were told.
  readonly drawn?: readonly DrawnAsk[]
}
export type YesTold = {
  readonly picks: YesPicks
  readonly by: Mine
  readonly drawn?: DrawnReplied
}

export type YesThread = {
  // The one answer whose questions wait: nothing was said to its agent since.
  readonly open: YesOpen | null

  // By an answer's key, what the person's next message picked of its questions.
  readonly told: ReadonlyMap<string, YesTold>

  // By a message's key, the words left once its picks are shown as thumbs.
  readonly rest: ReadonlyMap<string, string>
}

const answer_open = (entry: Answer, builds: boolean): YesOpen | null => {
  if (entry.writing === true || entry.failed) return null

  const drawn = builds ? drawn_asks(entry.text) : []
  if (drawn.length > 0) return { key: entry.key, asks: drawn, drawn }

  const asks = answer_yes(entry.text)?.asks
  return asks === undefined ? null : { key: entry.key, asks }
}

// Read in the order of the thread, of one chat. The next message the person sends after an
// answer is the reply to it, whatever it says: what was not picked then is no longer asked.
export function yes_thread(
  entries: readonly Entry[],
  names: readonly string[],
  lane_names: readonly string[],
  builds = true,
): YesThread {
  const told = new Map<string, YesTold>()
  const rest = new Map<string, string>()
  let open: YesOpen | null = null

  for (const entry of entries) {
    if (entry.type === 'answer') open = answer_open(entry, builds) ?? open

    if (
      entry.type !== 'mine' ||
      entry.workflow !== undefined ||
      entry.agent_sent === true ||
      entry.guest_name !== undefined
    ) {
      continue
    }

    const words = entry.text === null ? '' : lane_words(entry.text, names, lane_names)
    const drawn = open?.drawn ? drawn_replied(open.drawn, words) : null
    const replied = open === null || open.drawn ? null : yes_replied(open.asks, words)

    if (open !== null && drawn !== null) {
      told.set(open.key, { picks: yes_picks_none(open.asks), by: entry, drawn })
      rest.set(entry.key, '')
    }

    if (open !== null && replied !== null) {
      told.set(open.key, { picks: replied.picks, by: entry })
      rest.set(entry.key, replied.rest)
    }

    open = null
  }

  assert(told.size === rest.size, 'each answer told was told by one message')
  assert(open === null || !told.has(open.key), 'an answer that was told no longer waits')
  return { open, told, rest }
}

type YesChat = {
  readonly items: readonly ChatItem[] | null
  readonly messages: readonly AgentMessage[]
  readonly members: Joined
  readonly asked?: readonly AskedItem[]
}

// The same of a board's chat not on screen as a thread: the one with `lane`, or its only one.
export function yes_chat(chat: YesChat, locals: readonly Local[], lane: string | null) {
  const { members, messages, asked } = chat
  const all = thread_entries(chat.items ?? [], locals, null, messages, members, asked)
  const rooms = chat_rooms(all, members, reads_none)
  const lane_names = room_open(rooms, lane)?.names ?? []
  return yes_thread(lane_entries(all, lane, reads_none), chat_named(members, rooms), lane_names)
}

// Whether a message was thumbs alone and nothing is wrong with it: the thumbs then say it all.
export function yes_only(mine: Mine, rest: string | undefined): boolean {
  if (mine.workflow !== undefined || mine.agent_sent === true || mine.guest_name !== undefined) {
    return false
  }

  const carried =
    mine.include_sketch ||
    mine.selected_count !== undefined ||
    mine.cropped === true ||
    mine.filmed === true ||
    mine.voiced !== undefined
  return rest === '' && !carried && !receipt_trouble(mine.state) && mine.detail === null
}

// The thumbs pressed and not yet sent, of a few answers of each board, the newest last.
const held_key = (session: string) => `tldraw-sync.chat.yes.${session}`
const held_max = 8
const held_length_max = 8_192

type Held = Readonly<Record<string, unknown>>

const watchers = new Set<() => void>()
const held_now = new Map<string, { readonly text: string | null; readonly held: Held }>()
const held_none: Held = {}

function held_load(session: string): string | null {
  try {
    const text = window.localStorage.getItem(held_key(session)) ?? ''
    return text.length > held_length_max ? '' : text
  } catch {
    return null
  }
}

function held_read(session: string): Held {
  const text = held_load(session)
  const known = held_now.get(session)
  if (known !== undefined && known.text === text) return known.held

  let read: unknown = null

  try {
    read = text === null || text === '' ? null : JSON.parse(text)
  } catch {
    read = null
  }

  const held = read !== null && typeof read === 'object' && !Array.isArray(read) ? read : held_none
  held_now.set(session, { text, held: held as Held })
  return held as Held
}

// The thumbs held for an answer: none unless what was kept is of these very questions.
export function yes_held(session: string, open: YesOpen): YesPicks {
  const kept = held_read(session)[open.key]
  return yes_picks_valid(open.asks, kept) ? kept : yes_picks_none(open.asks)
}

export function yes_hold(session: string, open: YesOpen, picks: YesPicks): void {
  assert(yes_picks_valid(open.asks, picks), 'the thumbs held are of these questions')
  assert(open.asks.length > 1, 'one question alone is sent as it is pressed')
  const { [open.key]: _, ...others } = held_read(session)
  const kept = Object.entries(others).slice(-(held_max - 1))
  const next = Object.fromEntries([...kept, [open.key, picks]])
  const text = JSON.stringify(next)
  let stored: string | null = text

  try {
    window.localStorage.setItem(held_key(session), text)
  } catch {
    // Without storage the thumbs last as long as the page.
    stored = held_load(session)
  }

  held_now.set(session, { text: stored, held: next })

  for (const watch of watchers) watch()
}

// The lines that say the thumbs held, to go before the words the person sends.
export const yes_held_lines = (session: string, open: YesOpen | null): string =>
  open === null ? '' : yes_reply(open.asks, yes_held(session, open))

function yes_watch(changed: () => void): () => void {
  watchers.add(changed)
  return () => void watchers.delete(changed)
}

export function use_yes_held(session: string, open: YesOpen): YesPicks {
  useSyncExternalStore(yes_watch, () => held_read(session))
  return yes_held(session, open)
}
