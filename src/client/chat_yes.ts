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
  work_docked,
  type Answer,
  type Asked,
  type Entry,
  type Local,
  type Mine,
} from './chat_thread'

export type YesOpen = {
  readonly key: string
  readonly asks: readonly YesAsk[]

  readonly drawn?: readonly DrawnAsk[]

  readonly by: string | undefined
  readonly row: string

  readonly aside: boolean
  readonly passed: boolean
}
export type YesTold = {
  readonly picks: YesPicks
  readonly by: Mine
  readonly drawn?: DrawnReplied
}

export type YesThread = {
  readonly open: YesOpen | null

  readonly opens?: readonly YesOpen[]

  readonly told: ReadonlyMap<string, YesTold>

  readonly rest: ReadonlyMap<string, string>
}

export const yes_opens = (yes: YesThread): readonly YesOpen[] =>
  yes.opens ?? (yes.open === null ? [] : [yes.open])

export const yes_open_for = (yes: YesThread, key: string): YesOpen | null =>
  yes_opens(yes).find((open) => open.key === key) ?? null

const answer_open = (entry: Answer, builds: boolean): YesOpen | null => {
  if (entry.writing === true || entry.failed) return null

  const { key, author: by } = entry
  const place = { key, by, row: key, aside: false, passed: false }
  const drawn = builds ? drawn_asks(entry.text) : []
  if (drawn.length > 0) return { ...place, asks: drawn, drawn }

  const asks = answer_yes(entry.text)?.asks
  return asks === undefined ? null : { ...place, asks }
}

export const aside_key = (seq: number) => `agent:${seq}`

function aside_open(entry: Asked, builds: boolean): YesOpen | null {
  if (!builds || !entry.replier_lane || entry.failed) return null
  if (entry.reply === null || entry.seq === undefined) return null

  const drawn = drawn_asks(entry.reply)
  if (drawn.length === 0) return null

  const place = { by: entry.to, row: entry.key, aside: true, passed: false }
  return { key: aside_key(entry.seq), asks: drawn, drawn, ...place }
}

const passed = (open: YesOpen): YesOpen => (open.passed ? open : { ...open, passed: true })

export function yes_thread(
  entries: readonly Entry[],
  names: readonly string[],
  lane_names: readonly string[],
  builds = true,
): YesThread {
  const told = new Map<string, YesTold>()
  const rest = new Map<string, string>()
  let opens: YesOpen[] = []

  for (const entry of entries) {
    if (entry.type !== 'mine') {
      const asked = entry.type === 'answer'
        ? answer_open(entry, builds)
        : entry.type === 'asked' ? aside_open(entry, builds) : null
      if (asked !== null) opens = [...opens.map(passed), asked]
      else if (!work_docked(entry)) opens = opens.map(passed)
    }

    if (
      entry.type !== 'mine' ||
      entry.workflow !== undefined ||
      entry.agent_sent === true ||
      entry.guest_name !== undefined
    ) {
      continue
    }

    if (opens.length === 0) continue
    const words = entry.text === null ? '' : lane_words(entry.text, names, lane_names)

    for (const open of opens) {
      if (open.aside) continue

      if (open.drawn === undefined) {
        const replied = yes_replied(open.asks, words)
        if (replied === null) continue
        told.set(open.key, { picks: replied.picks, by: entry })
        rest.set(entry.key, replied.rest)
        continue
      }

      const drawn = drawn_replied(open.drawn, words)
      if (drawn === null) continue
      told.set(open.key, { picks: yes_picks_none(open.asks), by: entry, drawn })
      rest.set(entry.key, '')
    }

    opens = []
  }

  const open = opens.at(-1) ?? null
  assert(
    [...told.values()].every((one) => rest.has(one.by.key)),
    'each answer told was told by one message',
  )
  assert(open === null || !told.has(open.key), 'an answer that was told no longer waits')
  return { open, ...(opens.length > 1 && { opens }), told, rest }
}

type YesChat = {
  readonly items: readonly ChatItem[] | null
  readonly messages: readonly AgentMessage[]
  readonly members: Joined
  readonly asked?: readonly AskedItem[]
}

export function yes_chat(chat: YesChat, locals: readonly Local[], lane: string | null) {
  const { members, messages, asked } = chat
  const all = thread_entries(chat.items ?? [], locals, null, messages, members, asked)
  const rooms = chat_rooms(all, members, reads_none)
  const lane_names = room_open(rooms, lane)?.names ?? []
  return yes_thread(lane_entries(all, lane, reads_none), chat_named(members, rooms), lane_names)
}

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

type YesAsked = Pick<YesOpen, 'key' | 'asks'>

export function yes_held(session: string, open: YesAsked): YesPicks {
  const kept = held_read(session)[open.key]
  return yes_picks_valid(open.asks, kept) ? kept : yes_picks_none(open.asks)
}

export function yes_hold(session: string, open: YesAsked, picks: YesPicks): void {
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
    stored = held_load(session)
  }

  held_now.set(session, { text: stored, held: next })

  for (const watch of watchers) watch()
}

export const yes_held_lines = (session: string, open: YesAsked | null): string =>
  open === null ? '' : yes_reply(open.asks, yes_held(session, open))

function yes_watch(changed: () => void): () => void {
  watchers.add(changed)
  return () => void watchers.delete(changed)
}

export function use_yes_held(session: string, open: YesAsked): YesPicks {
  useSyncExternalStore(yes_watch, () => held_read(session))
  return yes_held(session, open)
}
