// A board's chat as one page holds it: the conversation read from the Mac, a mark of the answers
// this device has seen, and each chat's draft with its one request in flight. Any page with the
// board's link reads and sends. Each belongs to one board: another board's page starts with its
// own.

import { lane_key } from './agent_open'
import { use_chat_page } from './chat_page_link'
import { chat_of } from '../shared/board_news'
import type { WorkflowAbout } from '../shared/workflows'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from 'tldraw'
import { assert, AssertionError } from '../shared/assert'
import { all_sleeping } from './agent_presence'
import { listening_key } from '../shared/board_chat'
import type { AgentMessage, AskedItem, ChatItem, ChatResponse } from '../shared/board_chat'
import { chat_poll_interval_ms } from '../shared/constants'
import {
  chat_fetch,
  draft_length_max,
  draft_empty,
  draft_filmed,
  agent_end,
  agent_models,
  agent_start,
  agent_think,
  event_stop,
  question_choose,
  pictures_added,
  pictures_fields,
  pictures_of,
  send_event,
  send_prepare,
  SendError,
  type Denied,
  type Draft,
  type Outcome,
  type Receipt,
  type Send,
  type YesLines,
} from './chat_delivery'
import {
  chat_named,
  chat_rooms,
  lane_addressed,
  lane_chat,
  lane_named,
  lane_open,
  lane_words,
  reads_advanced,
  reads_by_chat,
  reads_by_lane,
  reads_compact,
  reads_none,
  room_open,
  unread_total,
  type Joined,
  type Reads,
} from './chat_lanes'
import { request_time_ms, thread_entries, type Local } from './chat_thread'
import { drawn_reply } from '../shared/drawn_asks'
import { yes_chat, yes_held, yes_held_lines, type YesOpen } from './chat_yes'
import { yes_replied, yes_reply, type YesPicks } from '../shared/answer_yes'
import { takes_named } from '../shared/take'
import type { Selection } from '../shared/chat_selection'
import type { CropDraft } from '../shared/chat_crop'
import { use_thumbs } from './picture_thumbs'
import { gif_shown } from './gif_held'
import { media_forget, media_keep } from './media_kept'
import { voice_joined, voice_strip } from './voice_kept'
import { use_film, type Film, type FilmLanded } from './chat_film'
import {
  board_draft_split,
  draft_voiced,
  slot_get,
  slot_keep,
  slot_phase,
  slot_release,
  slot_set,
  slot_store,
  slot_update,
  request_returned,
  use_slot,
  type Slot,
  type SlotView,
} from './composer_slots'
import { member_chat, member_id_valid, member_label_valid } from '../shared/board_member'
import type { VideoRef } from '../shared/chat_video'
import { thinking_shown_valid } from '../shared/agent_models'
import { type AgentGauges, gauges_valid } from '../shared/agent_gauges'
import type { Effort, Thinkers, ThinkingShown } from '../shared/agent_models'
import { on_return } from './reconnect_watch'
import { request_page } from './page_in_front'
import { mark_get, mark_set } from './device_marks'
import { follow_hub, follow_reads_changed, use_follow_reads_tick } from './follow_client'
import { read_lanes_merge, type FollowReads } from '../shared/follow_state'

export type Chat = {
  readonly items: readonly ChatItem[] | null
  readonly messages: readonly AgentMessage[]

  // What the agents asked one another, shown in the asker's conversation.
  readonly asked?: readonly AskedItem[]
  readonly agents: readonly string[]

  // The agents connected now. Read alongside the conversation, and told at once when one comes
  // or goes, since the board lets a held question go then.
  readonly listening: readonly string[]
  readonly sleeping?: readonly string[]
  readonly answers_count: number
  readonly denied: boolean

  // The agents the person could start here, set up on the Mac, and the one starting.
  readonly startable: readonly string[]
  readonly starting: string | null

  // The agent the person last started here, by its name, once the board knows which it is.
  readonly started?: string

  // Every agent of the board, even one alone, by name, and as the board knows each: with its id,
  // and the chat it carries on when it carries on one another agent began.
  readonly crew: readonly string[]
  readonly members: Joined

  // How hard each working agent thinks, by its id, where the person may change it.
  readonly thinking: Readonly<Record<string, ThinkingShown>>

  // How much each working agent has left, by its id, where its board says.
  readonly gauges: Readonly<Record<string, AgentGauges>>
  readonly refresh: () => void
}

// Read one question at a time while the page is shown. The board holds each question until
// the chat changes, so an answer shows as it is given; a board that cannot hold one is asked
// again at the plain interval. A reply that says nothing changed is a few dozen bytes.
export function use_chat(session: string, linked: boolean, viewing: boolean): Chat {
  const [chat, chat_set] = useState<Omit<Chat, 'refresh'>>(chat_unread)
  const wake = useRef<() => void>(() => undefined)
  const readable = linked || viewing

  // Give up the old read during unmount, before the next board lays out its
  // drawing. A passive cleanup left it running through that whole first paint.
  useLayoutEffect(() => {
    // An unstaffed board has no live traffic, but its conversation can still be opened.
    if (!readable) return

    const reader = chat_reader(session, linked, chat_set)
    wake.current = reader.run
    reader.run()

    // A question asked before the page was out of sight may never be answered: it is let go.
    const unreturned = on_return(reader.run)
    return () => {
      unreturned()
      reader.stop()
      wake.current = () => undefined
    }
  }, [session, linked, readable])

  const refresh = useCallback(() => wake.current(), [])
  return { ...chat, refresh }
}

type ChatShown = Omit<Chat, 'refresh'>
type Show = (chat: ChatShown) => void

const chat_unread: ChatShown = {
  items: null,
  messages: [],
  agents: [],
  listening: [],
  answers_count: 0,
  denied: false,
  startable: [],
  starting: null,
  crew: [],
  members: [],
  thinking: {},
  gauges: {},
}

// A refresh and a shutdown both cancel the read. Only a refresh asks for a successor.
type Reader =
  | { phase: 'empty' | 'ended' }
  | { phase: 'reading' | 'restarting'; stop: AbortController }
  | { phase: 'waiting'; timer: number }

// Who a reader shows as connected and as members, in the keys the board compares.
function keys_shown(shown: ChatShown | null): { here?: string; roster?: string } {
  if (shown === null) return {}

  const roster = listening_key(shown.members.map((member) => member.id))
  return { here: listening_key(shown.listening, shown.sleeping), roster }
}

export function chat_reader(session: string, linked: boolean, show: Show, ask = chat_read) {
  let reader: Reader = { phase: 'empty' }
  let since: number | null = null
  let away: string | undefined
  let shown: ChatShown | null = null
  let starting = false

  // Whether the board answered with something new, so the next question follows at once. A
  // question that got no answer, as while the network is out, is told apart: the page asks
  // again, rather than taking silence for the board's last word.
  const read = async (gone: AbortSignal): Promise<'news' | 'answered' | 'none'> => {
    const { here, roster } = keys_shown(shown)
    const chat = window.document.hidden ? null : await ask(session, since, gone, here, roster, away)

    if (reader.phase === 'ended' || chat === null) return 'none'

    // While an agent starts, the board is asked again, at the plain interval, until it joins.
    starting = 'denied' in chat && chat.starting !== null

    if ('denied' in chat) {
      since = shown = null
      show(chat_denied(chat))
      return 'answered'
    }

    const next = chat_news(shown, chat)

    if (next === null) return 'answered'

    if (chat.items !== null) [since, away] = [chat.changes_count, chat.away]

    show((shown = next))
    return 'news'
  }
  const run = () => {
    if (reader.phase === 'ended' || reader.phase === 'restarting') return
    if (reader.phase === 'reading') {
      reader = { phase: 'restarting', stop: reader.stop }
      return reader.stop.abort()
    }

    if (reader.phase === 'waiting') window.clearTimeout(reader.timer)
    const stop = new AbortController()
    reader = { phase: 'reading', stop }
    const began_ms = performance.now()
    void read(stop.signal).then((read_out) => {
      if (reader.phase === 'ended') return
      const again = reader.phase === 'restarting'

      // A board with no agent is read once its question is answered, unless asked again or
      // while an agent starts: one that got no answer is asked again, after a pause.
      if (!linked && !again && !starting && read_out !== 'none') {
        reader = { phase: 'empty' }
        return
      }

      const waited_ms = performance.now() - began_ms
      const pause_ms = again || read_out === 'news' ? 0 : chat_poll_interval_ms - waited_ms
      const timer = window.setTimeout(run, Math.max(chat_poll_pause_ms, pause_ms))
      reader = { phase: 'waiting', timer }
    })
  }
  const stop = () => {
    const prior = reader
    reader = { phase: 'ended' }
    if (prior.phase === 'waiting') window.clearTimeout(prior.timer)
    if (prior.phase === 'reading') prior.stop.abort()
  }
  return { run, stop }
}

const chat_denied = ({ startable, starting }: Denied): ChatShown => ({
  ...chat_unread,
  denied: true,
  startable,
  starting,
})

// Between questions, so a board that fails at once is not asked in a tight loop.
const chat_poll_pause_ms = 50

// What an answer changes on screen, or null for nothing. Who is on the board, and who of them is
// connected, can change while the conversation does not: that is news too, and the board is
// asked again at once, so a coming or going just after it is not missed.
function chat_news(shown: ChatShown | null, chat: ChatResponse): ChatShown | null {
  const agents = chat.agents ?? []
  const { items, listening, sleeping, answers_count } = chat
  const startable = chat.startable ?? []
  const starting = chat.starting ?? null
  const started = chat.started
  const crew = chat.crew ?? []
  const members = chat.members ?? []
  const thinking = thinking_read(chat.thinking)
  const gauges = gauges_read(chat.gauges)

  if (items !== null) {
    const messages = chat.messages ?? []
    const asked = [...(chat.asked ?? []), ...(chat.asked_away ?? [])]
    const offer = { startable, starting, started, crew, members, sleeping, thinking, gauges }
    return { items, messages, asked, agents, listening, answers_count, denied: false, ...offer }
  }

  if (shown === null) return null

  const same =
    names_same(shown.agents, agents) &&
    names_same(shown.listening, listening) &&
    names_same(shown.sleeping ?? [], sleeping ?? []) &&
    names_same(shown.startable, startable) &&
    names_same(shown.crew, crew) &&
    JSON.stringify(shown.members) === JSON.stringify(members) &&
    JSON.stringify(shown.thinking) === JSON.stringify(thinking) &&
    JSON.stringify(shown.gauges) === JSON.stringify(gauges) &&
    shown.starting === starting &&
    shown.started === started
  const offer = { startable, starting, started, crew, members, thinking, gauges }
  return same ? null : { ...shown, agents, listening, sleeping, ...offer }
}

// What the board says of each agent's thinking, keeping only what is whole.
function thinking_read(said: unknown): Record<string, ThinkingShown> {
  if (typeof said !== 'object' || said === null || Array.isArray(said)) return {}

  const entries = Object.entries(said).slice(0, agents_thinking_max)
  const whole = entries.filter(([id, one]) => member_id_valid(id) && thinking_shown_valid(one))
  assert(whole.length <= agents_thinking_max, 'a few agents think on a board')
  return Object.fromEntries(whole)
}

const agents_thinking_max = 64

// What the board says of how much each agent has left, keeping only what is whole.
function gauges_read(said: unknown): Record<string, AgentGauges> {
  if (typeof said !== 'object' || said === null || Array.isArray(said)) return {}

  const entries = Object.entries(said).slice(0, agents_thinking_max)
  const whole = entries.filter(([id, one]) => member_id_valid(id) && gauges_valid(one))
  assert(whole.length <= agents_thinking_max, 'a few agents work on a board')
  return Object.fromEntries(whole)
}

const names_same = (a: readonly string[], b: readonly string[]) => a.join('\n') === b.join('\n')

async function chat_read(
  session: string, since: number | null, gone: AbortSignal, here?: string, roster?: string,
  away?: string,
) {
  try {
    return await chat_fetch(session, since, gone, here, roster, away)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return null
  }
}

export const read_key = (session: string) => `tldraw-sync.chat.read.${session}`
const read_lanes_key = (session: string) => `tldraw-sync.chat.read.lanes.${session}`

// The answers this device has seen on this board, as counts of the board's answers. The
// first time a device reads a board, what is already there is history, not news. While the
// chat is on screen every answer in the lane on screen is seen as it arrives; an answer in
// another lane waits to be seen there. Other tabs on the device agree. The marks are kept by
// chat and given back by lane, as the chat reads them.
export function use_chat_read(session: string, chat: Chat, viewing: boolean, lane: string | null) {
  const [reads, reads_set] = useState<Reads>(() => reads_stored(session))
  const [visible, visible_set] = useState(() => !window.document.hidden)
  const remote_tick = use_follow_reads_tick()
  const loaded = chat.items !== null
  const joined = chat.members

  useEffect(() => {
    const changed = () => visible_set(!window.document.hidden)
    window.document.addEventListener('visibilitychange', changed)
    return () => window.document.removeEventListener('visibilitychange', changed)
  }, [])

  useEffect(() => {
    reads_set(reads_stored(session))
  }, [session, remote_tick])

  useEffect(() => {
    const heard = (event: StorageEvent) => {
      const ours = event.key === read_key(session) || event.key === read_lanes_key(session)
      if (ours) reads_set(reads_stored(session))
    }
    window.addEventListener('storage', heard)
    return () => window.removeEventListener('storage', heard)
  }, [session])

  useEffect(() => {
    if (!loaded) return

    const seen_now = viewing && (!follow_hub.active() || visible)
    const chat_on = lane === null ? null : lane_chat(joined, lane)
    const migrated = reads_by_chat(reads, joined)
    const advanced = reads_advanced(migrated, chat.answers_count, seen_now, chat_on)
    const entries = thread_entries(chat.items ?? [], [], advanced.all, chat.messages, joined)
    const next = reads_compact(advanced, entries, joined, chat.answers_count)

    if (next !== reads) {
      reads_set(next)
      reads_store(session, next)

      // The board list and Home stand outside the chat, and a page hears no storage event of
      // its own: untold, they kept marking what was just read here.
      follow_reads_changed()
    }
    if (next.all !== null && follow_hub.active()) {
      const remote = follow_hub.latest()?.reads[session]
      if (read_progress(next, remote) === 'dirty') {
        follow_hub.push_read({ board: session, all: next.all, lanes: next.lanes })
      }
    }
  }, [
    session,
    loaded,
    viewing,
    visible,
    lane,
    joined,
    reads,
    chat.items,
    chat.messages,
    chat.answers_count,
    remote_tick,
  ])

  const by_lane = useMemo(() => reads_by_lane(reads, joined), [reads, joined])
  const entries = thread_entries(chat.items ?? [], [], reads.all, chat.messages, joined)
  return { read_seq: reads.all, reads: by_lane, unread: unread_total(entries, by_lane) }
}

const count_stored = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function reads_stored(session: string): Reads {
  try {
    const all = Number(mark_get(read_key(session)) ?? 'NaN')
    const kept: unknown = JSON.parse(mark_get(read_lanes_key(session)) ?? '{}')
    const pairs = kept !== null && typeof kept === 'object' ? Object.entries(kept) : []
    const lanes = pairs.filter(
      (pair): pair is [string, number] => pair[0] !== '' && count_stored(pair[1]),
    )
    return { all: count_stored(all) ? all : null, lanes: Object.fromEntries(lanes) }
  } catch {
    return { all: null, lanes: {} }
  }
}

// One answer seen from elsewhere than its chat, as Home's tick sees it: its chat's mark goes up
// to it. An answer in no chat is seen in every one. A board this device has never read is all
// history already.
export function answer_seen(session: string, seq: number, chat: string | null): void {
  assert(Number.isSafeInteger(seq) && seq > 0, 'an answer has a place among the answers')
  const reads = reads_stored(session)

  if (reads.all === null) {
    follow_hub.push_read({ board: session, ...(chat === null ? { all: seq } : { chat, seq }) })
    return
  }

  if (chat === null) {
    if (reads.all < seq) {
      reads_store(session, { ...reads, all: seq })
      follow_reads_changed()
    }
    follow_hub.push_read({ board: session, all: seq })
    return
  }

  if (Math.max(reads.all, reads.lanes[chat] ?? 0) < seq) {
    reads_store(session, { ...reads, lanes: { ...reads.lanes, [chat]: seq } })
    follow_reads_changed()
  }
  follow_hub.push_read({ board: session, chat, seq })
}

// Whether this device holds any read mark (overall or per-lane) ahead of the host's marks.
function read_progress(local: Reads, remote: FollowReads | undefined) {
  if (local.all === null) return 'unread'
  if (remote === undefined || local.all > remote.all) return 'dirty'
  for (const [lane, mark] of Object.entries(local.lanes)) {
    if (mark > Math.max(remote.all, remote.lanes[lane] ?? 0)) return 'dirty'
  }
  return 'synced'
}

export function reads_ahead(local: Reads, remote: FollowReads | undefined): boolean {
  return read_progress(local, remote) === 'dirty'
}

// Merge synced read watermarks from the host into this device's local marks, monotonically.
export function reads_merge_remote(session: string, remote: FollowReads): boolean {
  const local = reads_stored(session)
  const next_all = Math.max(local.all ?? 0, remote.all)
  const lanes = read_lanes_merge(next_all, local.lanes, remote.lanes)
  const lane_changed =
    Object.keys(lanes).length !== Object.keys(local.lanes).length ||
    Object.entries(lanes).some(([key, mark]) => local.lanes[key] !== mark)
  const changed = local.all === null || next_all !== local.all || lane_changed
  if (!changed) return false
  reads_store(session, { all: next_all, lanes })
  return true
}

function reads_store(session: string, reads: Reads): void {
  assert(count_stored(reads.all), 'a read mark is a count')
  assert(Object.values(reads.lanes).every(count_stored), 'a read mark is a count')
  const lanes = read_lanes_merge(reads.all, reads.lanes, {})
  mark_set(read_key(session), String(reads.all))
  mark_set(read_lanes_key(session), JSON.stringify(lanes))
}

// The chat on screen, on a board with several: the one last chosen on this device, or the chat
// it was carried on into, else the first. Null on a board with one. An agent started from this
// device opens its chat once it joins.
type LaneSelection =
  | { phase: 'selected' }
  | { phase: 'waiting'; crew: readonly string[]; at_ms: number; there?: true }

// An agent started on a board from the chat of another, by the board: who was there before it.
// The board's own chat, opened by the start, turns to the agent once the board names it.
const started_there = new Map<string, LaneSelection>()

type Waiting = Extract<LaneSelection, { phase: 'waiting' }>

// Read only from the start on, a crew does not say who came last: the board does.
function crew_new({ crew, there }: Waiting, chat: ChatShown): string | undefined {
  return chat.crew.find((name) => !crew.includes(name) && (!there || name === chat.started))
}

export function chat_start_follow(board: string, crew: readonly string[]): void {
  started_there.set(board, { phase: 'waiting', crew, at_ms: Date.now(), there: true })
}


type ChatSurface = 'board' | 'sheet'

// Kept to some of the board's chats, as a workflow's panel is, the chat on screen is always
// named, since the board has others, and the one chosen is the panel's alone: it neither turns
// the board's chat nor is kept for it.
function use_chat_lane(
  session: string,
  chat: ChatShown,
  joined: Joined,
  surface: ChatSurface,
  kept: boolean,
) {
  const [chosen, chosen_set] = useState<string | null>(() => (kept ? null : lane_stored(session)))
  const entries = thread_entries(chat.items ?? [], [], null, chat.messages, joined, chat.asked)
  const lane = lane_open(chat_rooms(entries, joined, reads_none), joined, chosen, kept)
  const lane_keep = useCallback(
    (name: string) => {
      chosen_set(name)
      if (!kept) chat_lane_keep(session, name)
    },
    [session, kept],
  )
  const lane_set = useCallback(
    (name: string) => {
      lane_keep(name)
      if (!kept) follow_hub.push_place({ board: session, lane: lane_chat(joined, name) })
    },
    [session, joined, lane_keep, kept],
  )

  // A board follows another screen's chat. A sheet has its own recipient, chosen
  // by the ask or workflow. A late place must not change who gets that reply.
  use_lane_kept(session, surface, kept, chosen_set)
  useEffect(() => {
    if (surface === 'sheet') return
    return follow_hub.on_place((place) => {
      if (place.board === session && place.lane !== null) lane_keep(place.lane)
    })
  }, [session, lane_keep, surface])

  // The chat chosen is kept by its id once its agent is known here, as the marks of what has
  // been read are: kept by the agent's name, ending the agent of the chat on screen turned the
  // chat to another as soon as the board held a second earlier chat.
  useEffect(() => {
    const kept = chosen === null ? null : lane_chat(joined, chosen)

    if (kept !== null && kept !== chosen) lane_keep(kept)
  }, [chosen, joined, lane_keep])
  const there = surface === 'board' && !kept ? started_there.get(session) : undefined
  const selection = useRef<LaneSelection>(there ?? { phase: 'selected' })
  const crew = useRef(chat.crew)
  crew.current = chat.crew
  const follow = useCallback(() => {
    selection.current = { phase: 'waiting', crew: crew.current, at_ms: Date.now() }
  }, [])
  useEffect(() => {
    const waiting = selection.current
    if (waiting.phase === 'selected') return

    if (Date.now() - waiting.at_ms > follow_ms_max) {
      started_there.delete(session)
      selection.current = { phase: 'selected' }
      return
    }

    const joined_now = crew_new(waiting, chat)

    if (joined_now === undefined) return

    started_there.delete(session)
    selection.current = { phase: 'selected' }
    lane_set(joined_now)
  }, [session, chat.crew, chat.started, lane_set])
  return { lane, lane_set, follow }
}

const lane_kept_listeners = new Set<(session: string, name: string) => void>()

function use_lane_kept(
  session: string,
  surface: ChatSurface,
  kept: boolean,
  choose: (name: string) => void,
) {
  useEffect(() => {
    if (surface === 'sheet' || kept) return
    const on_kept = (target: string, name: string) => {
      if (target === session) choose(name)
    }
    lane_kept_listeners.add(on_kept)
    return () => {
      lane_kept_listeners.delete(on_kept)
    }
  }, [session, surface, kept, choose])
}

// The chat a board opens on, on this device: an agent's name, or its chat's id.
export function chat_lane_keep(session: string, name: string): void {
  mark_set(lane_key(session), name)
  for (const listener of lane_kept_listeners) listener(session, name)
}

// As long as the board waits for a started agent to join.
const follow_ms_max = 120_000

export function lane_stored(session: string): string | null {
  return mark_get(lane_key(session))
}

const thumbs_store = () => window.localStorage

// A video that arrives goes into the message of the chat it was chosen for, wherever the person
// is now.
const film_landed: FilmLanded = (session, chat, video) =>
  slot_update(session, chat, (draft) => draft_filmed(draft, video))

// The chat the field writes in, by its id, on a board with several; else none.
function composer_chat(lane: string | null, joined: Joined): string | undefined {
  if (lane === null) return undefined

  const chat = lane_chat(joined, lane)
  return member_label_valid(chat) ? chat : undefined
}

type ComposerProps = {
  session: string
  online: boolean
  linked: boolean
  editor: Editor | null
  chat: Chat

  // The agent the field's words go to, on a board with several.
  lane: string | null

  // Another board (and page) the person is currently viewing beside this chat.
  viewing_context?: { readonly board: string; readonly page?: string }
}

type BoardChatProps = {
  session: string
  linked: boolean
  online: boolean
  editor: Editor | null
  viewing: boolean
  viewing_context?: { readonly board: string; readonly page?: string }
  first?: ChatResponse

  // The board has yet to say whether an agent is linked: until then none is said to be missing.
  linked_asking?: boolean

  // The board on screen, where it is not this chat's: a new agent starts there.
  starts_on?: StartsOn

  // Only these of the board's chats, by the id of the agent that began each, as a workflow's
  // panel shows them. What is read and where a message goes are still the whole board's.
  chats?: readonly string[]
}

export type StartsOn = {
  readonly board: string
  readonly title: string

  // Its chat takes this one's place, to talk to the agent as it joins.
  readonly opened: () => void
}

// The board's chat kept to some of its chats, by the id of the agent that began each: their
// lines, what their agents asked or were asked, and their agents. The board's other chats are
// left out, so the list of chats, the agents shown and Start read as though they were not there.
export function chat_kept<Shown extends ChatShown>(chat: Shown, chats: readonly string[]): Shown {
  const all = chat.members
  const kept = (id: string | null | undefined) => typeof id === 'string' && chats.includes(id)
  const chat_named = (label: string, id: string | undefined) => {
    const who = all.find((one) => one.label === label)
    return id ?? (who === undefined ? null : member_chat(who))
  }
  const members = all.filter((who) => kept(member_chat(who)))
  const items = chat.items?.filter((item) => kept(chat_of(all, item.claim, item.text))) ?? null
  const messages = chat.messages.filter((said) => kept(chat_of(all, said.author, null)))
  const asked = chat.asked?.filter(
    // A question from another board sits in the conversation of the agent asked here, and one
    // asked there in the asker's: the other's name here is another board's, by chance.
    (one) =>
      one.at !== undefined ? kept(chat_named(one.by, one.by_chat))
        : one.from === undefined
        ? kept(chat_named(one.by, one.by_chat)) || kept(chat_named(one.to, one.to_chat))
        : kept(chat_named(one.to, one.to_chat)),
  )
  const here = new Set(members.map((who) => who.label))
  const heard = new Set(here)
  for (const item of items ?? []) if (item.claim) heard.add(item.claim.label)
  for (const said of messages) if (said.author) heard.add(said.author.label)
  const of = (names: readonly string[], known: Set<string>) => names.filter((n) => known.has(n))
  assert(members.length <= all.length, 'a chat kept adds no agents')
  return {
    ...chat,
    items,
    messages,
    asked,
    members,
    agents: of(chat.agents, heard),
    crew: of(chat.crew, here),
    listening: of(chat.listening, here),
    ...(chat.sleeping && { sleeping: of(chat.sleeping, here) }),
  }
}

// Everything a page needs for its board's chat, whichever view is shown: the unread mark
// stays current on the tabs, and a message in flight settles even after the chat is left.
export function use_board_chat(props: BoardChatProps, surface: ChatSurface) {
  const { session, linked, viewing } = props
  const live = use_chat(session, linked, viewing)
  // Home has read the conversation to show an answer. Use that same
  // response until the chat's own reader answers, never after a refusal.
  const first = useMemo(() => {
    if (props.first?.session !== session) return null
    return chat_news(null, props.first)
  }, [session, props.first])
  const chat = first && live.items === null && !live.denied
    ? { ...first, refresh: live.refresh }
    : live
  const { chats } = props
  const shown = useMemo(() => (chats ? chat_kept(chat, chats) : chat), [chat, chats])
  const joined = shown.members
  const lanes = use_chat_lane(session, shown, joined, surface, !!chats)
  const { lane, lane_set: lane_keep, follow } = lanes
  const board = surface === 'board' && !chats
  const items = shown.items
  const linked_page = { session, board, editor: props.editor, items, joined, lane_set: lane_keep }
  const lane_set = use_chat_page(linked_page)
  const { read_seq, reads, unread } = use_chat_read(session, chat, viewing, lane)
  const composer_props = { ...props, chat, lane }
  const composer = use_composer(composer_props)
  const asking = props.linked_asking === true && props.online
  const present = asking ? null : agents_present(shown, linked, props.online)
  const refresh = chat.refresh
  const stop = useCallback(
    (id: string) => void event_stop(session, id).then(refresh, refresh),
    [session, refresh],
  )
  const agents = use_agent_actions(session, refresh, follow, props.starts_on)
  return {
    chat: shown,
    joined,
    present,
    sleeping: present === true && all_sleeping(shown),
    read_seq,
    reads,
    unread,
    lane,
    lane_set,
    composer,
    composer_props,
    stop,
    actions: agents,
  }
}

// What the person does to the board's agents: start one, end one, answer one's question. Each
// says how it went, for the place it was pressed: done, refused, or this device not paired.
export type AgentActions = {
  // In a new chat, or carrying on the chat named by the id of the agent that began it; with the
  // model chosen, or the agent's own; for a workflow's Edit or Investigate panel, told which.
  start: (
    agent: string,
    chat?: string,
    model?: string,
    effort?: Effort,
    about?: WorkflowAbout,
  ) => Promise<AgentOutcome>
  end: (agent: string) => Promise<AgentOutcome>
  choose: (id: string, key: string, choice: number) => Promise<AgentOutcome>

  // The models each agent may work with, or null when the board does not say.
  models: () => Promise<Record<string, Thinkers> | null>

  // The level a working agent thinks at from the person's next message, by its id.
  think: (member: string, effort: Effort) => Promise<AgentOutcome>

  // The board a new agent starts on, by its title, where that is not the chat's own.
  start_place?: string
}

export type AgentOutcome = 'done' | 'refused' | 'unpaired' | 'changed'

function use_agent_actions(
  session: string,
  refresh: () => void,
  follow: () => void,
  starts_on?: StartsOn,
): AgentActions {
  // A stale picker must fetch a new offer before the person retries.
  const [revision, revise] = useState(0)
  return useMemo(() => {
    const told = async (sent: Promise<boolean | 'unpaired' | 'changed'>): Promise<AgentOutcome> => {
      const outcome = await sent.catch(() => false as const)
      refresh()
      if (outcome === 'changed') revise((last) => last + 1)
      if (typeof outcome === 'string') return outcome
      return outcome ? 'done' : 'refused'
    }
    return {
      start: async (agent, chat, model, effort, about) => {
        // One that carries a chat on joins the board that chat is on.
        if (starts_on !== undefined && chat === undefined) {
          const { board, opened } = starts_on
          const outcome = await told(agent_start(board, agent, chat, model, effort, about))
          if (outcome === 'done') opened()
          return outcome
        }
        follow()
        return told(agent_start(session, agent, chat, model, effort, about))
      },
      end: (agent) => told(agent_end(session, agent)),
      choose: (id, key, choice) => told(question_choose(session, id, key, choice)),
      models: () => agent_models(session),
      think: (member, effort) => told(agent_think(session, member, effort)),
      ...(starts_on !== undefined && { start_place: starts_on.title }),
    }
  }, [session, refresh, follow, revision, starts_on])
}

// Whether an agent is connected now to hear what is sent, or null until the board has said.
// Without the Mac, or with no agent linked, none is.
export function agents_present(chat: Chat, linked: boolean, online: boolean): boolean | null {
  if (!online || !linked || chat.denied) return false

  if (chat.items === null) return null

  return chat.listening.length > 0
}

export type Composer = ReturnType<typeof use_composer>

// The composer of the chat on screen. Its message and its request are that chat's own, held
// apart from the composer (`composer_slots.ts`): turned to another chat, the field shows that
// chat's, and a message that waits in one chat never holds up another's.
function use_composer(props: ComposerProps) {
  const { session } = props
  const on = composer_chat(props.lane, props.chat.members)
  const slot = use_slot(session, on)
  const { view } = slot
  use_board_split(props, on)
  use_pending_settled(props.chat.items, slot)
  const { thumbs, ...thumbs_kept } = use_thumbs(session, thumbs_store)
  const editable = () => slot_phase(slot) === 'editing'
  const attached = (next: Draft) => slot_keep(slot, next, { refusal: null })
  const carried = composer_carried(slot, editable, attached, () => film.drop())
  const choosable = () => editable() && props.linked
  const film = use_film(session, on, choosable, carried.video_set, film_landed)
  const flight = { props, slot, thumbs_kept, film }
  const send = () => void composer_send({ ...flight, slot: slot_get(session, slot.chat) })
  const send_led = (lead: string) =>
    composer_send_led({ ...flight, slot: slot_get(session, slot.chat) }, lead)
  const retry = () => void composer_retry(flight)
  const discard = () => composer_discard(flight)

  // Something held by the message that waits is let go: the message comes back to the field,
  // as Discard brings it, without that.
  const without = (remove: () => void) => {
    discard()
    remove()
  }
  const change = (text: string) => composer_change(slot, text)
  const carry = (name: string, words: string) => composer_carry(props, slot, name, words)
  const aside = (
    ...args: [string, Selection | undefined, (request_id: string) => void, CropDraft?]
  ) => (view.readable ? composer_aside(flight, ...args) : aside_unreadable)
  const yes = (open: YesOpen, picks: YesPicks) =>
    view.readable ? composer_yes(flight, open, picks) : aside_unreadable
  const say = (ask: string, said: string) =>
    view.readable ? composer_reply(flight, drawn_reply(ask, said)) : aside_unreadable
  const returned_set = (returned: SlotView['returned']) => slot_set(slot, { returned })
  const locals = composer_locals(view.sent, view.draft.pending, view.busy, view.doubt)
  const { readable, stored, busy, refusal, returned } = view
  const acts = {
    send,
    send_led,
    retry,
    discard,
    without,
    change,
    carry,
    aside,
    yes,
    say,
    returned_set,
  }
  // What was sent is in the thread at once, and the field is free of it. Refused, it is back.
  const text = busy && view.leaving ? '' : view.draft.text
  const shown = { ...view.draft, text, readable, stored, busy, refusal, locals, returned, thumbs }
  return { ...shown, at: on, film, ...acts, ...carried }
}

// Keep a local field and make sure the other devices can catch up: only words this device
// changed go out, so settling a waiting request never republishes stale ones over newer
// words typed on another device.
function slot_keep_synced(
  slot: Slot,
  draft: Draft,
  also: Partial<SlotView> = {},
  cleared: string | null = null,
): void {
  const before = slot.view.draft.text
  slot_keep(slot, draft, also, false)
  if (draft.text === before) return
  if (cleared !== null && !follow_hub.draft_clear_safe(slot.session, slot.chat, cleared)) return
  follow_hub.push_draft(slot.session, slot.chat ?? null, draft.text, cleared ?? undefined)
}

function composer_change(slot: Slot, text: string): void {
  if (slot.view.busy || text.length > draft_typing_length_max) return

  const next = { ...slot.view.draft, text, yes_field: null }
  slot_keep_synced(slot, next, { refusal: null })
}

// On a board with several agents, a name finished in the field turns the chat to that agent's:
// the words after the name go to that chat's message, after its own words where there is room,
// else they stay in the chat they were typed in.
function composer_carry(props: ComposerProps, slot: Slot, name: string, words: string): void {
  if (slot.view.busy || words.length > draft_typing_length_max) return

  const known = props.chat.members.some((who) => who.label === name)
  const to = known ? composer_chat(name, props.chat.members) : undefined

  if (to === undefined || to === slot.chat) return composer_change(slot, words)

  const there = slot_get(slot.session, to)
  const held = there.view.draft.text
  // A local edit may follow an uncertain send. A remote draft may not replace it.
  const phase = slot_phase(there)
  const free = phase === 'editing' || phase === 'pending'
  const room = free && held.length + 2 + words.length <= draft_typing_length_max

  if (room) {
    composer_change(slot, '')
    composer_change(there, words_join(held, words))
  } else {
    composer_change(slot, words)
  }

  slot_release(there)
}

// Once the board has several chats, the one draft an earlier page kept for the whole board is
// given out to the chats it belongs to.
function use_board_split({ session, chat }: ComposerProps, on: string | undefined) {
  const heard = chat.items !== null
  const joined = useRef(chat.members)
  joined.current = chat.members
  useEffect(() => {
    if (on !== undefined && heard) board_draft_split(session, joined.current, on)
  }, [session, on, heard])
}

// What is attached to the draft and how it changes. Nothing changes while a message is on
// its way, or when the draft could not be read.
function composer_carried(
  slot: Slot,
  editable: () => boolean,
  keep: (next: Draft) => void,
  film_drop: () => void,
) {
  // Shapes take the place of a video too, even one still on its way.
  const attach = (fields: Pick<Draft, 'selection' | 'preview'>) => {
    if (!editable()) return

    if (fields.selection) film_drop()

    keep(draft_attached(slot.view.draft, fields))
  }

  // One more picture for the message, after those it holds. Throws a `SendError` that says
  // why when the message can carry no more.
  const picture_add = (picture: CropDraft) => {
    if (!editable()) return

    const pictures = pictures_added(pictures_of(slot.view.draft), picture)
    keep({ ...draft_attached(slot.view.draft, {}), ...pictures_fields(pictures) })
  }
  const picture_remove = (index: number) => {
    if (!editable()) return

    const pictures = pictures_of(slot.view.draft).filter((_, at) => at !== index)
    keep({ ...slot.view.draft, ...pictures_fields(pictures) })
  }
  // The next message's recording, which may be made while the last message is on its way.
  const voice_set = (voice: Draft['voice']) => {
    if (slot.view.readable) keep(draft_voiced(slot.view.draft, voice))
  }

  // A video arrives while the field is free, or while a message made beside it is sent: that
  // one never takes what the field holds.
  const video_set = (video: VideoRef | undefined) => {
    const next = draft_filmed(slot.view.draft, video)

    if (next !== null) keep(next)
  }
  return { attach, picture_add, picture_remove, voice_set, video_set }
}

// Shapes take the place of whatever was attached, and go without a recording or a video, as a
// request must. With no shapes, nothing is attached: a recording or a video stays, for
// pictures to go beside.
function draft_attached(draft: Draft, fields: Pick<Draft, 'selection' | 'preview'>): Draft {
  const { selection, preview } = fields
  const voice = selection ? undefined : draft.voice
  const video = selection ? undefined : draft.video
  return { ...draft, selection, preview, crop: undefined, crops: undefined, voice, video }
}

// What this device holds that the board's chat may not show yet. A confirmed request is shown
// as confirmed until the board's chat shows it itself; an unconfirmed one, until it is sent.
function composer_locals(
  sent: { send: Send; receipt: Receipt } | null,
  pending: Send | null,
  busy: boolean,
  doubt: string,
): Local[] {
  const locals: Local[] = []

  if (sent !== null) {
    const { send, receipt } = sent
    locals.push({ send, state: receipt.state, at_ms: receipt.created_at_ms, detail: '' })
  }

  if (pending !== null) {
    const state = busy ? 'sending' : 'unconfirmed'
    const at_ms = request_time_ms(pending.request_id)
    locals.push({ send: pending, state, at_ms, detail: busy ? '' : doubt })
  }

  assert(locals.length <= 2, 'one request confirmed and one waiting, at most')
  return locals
}

// What may be typed: one note and room for words handed back after a refusal.
const draft_typing_length_max = 16384
assert(draft_typing_length_max + 2 + 8000 <= draft_length_max, 'handed-back words always fit')

// A request this device could not confirm, which the board turns out to hold, was sent: the
// board shows it now, and it is never sent again. One still in flight is its send's to settle.
// Asked again whenever the chat, the request or the chat on screen changes: a request moved
// into a chat from the board's old draft is settled as soon as it is there.
function use_pending_settled(items: readonly ChatItem[] | null, slot: Slot) {
  const { busy } = slot.view
  const pending = slot.view.draft.pending?.request_id ?? null
  useEffect(() => {
    if (slot.view.busy || items === null || slot.view.draft.pending?.request_id !== pending) return

    if (pending !== null && items.some((item) => item.request_id === pending)) {
      slot_keep_synced(slot, { ...slot.view.draft, pending: null, aside: undefined }, { doubt: '' })
    }
  }, [items, busy, pending, slot])
}

// A send of one chat's message: what it is sent from, and the chat it settles in, whichever
// chat is on screen by then.
type Flight = {
  props: ComposerProps
  slot: Slot

  // Small copies of a request's pictures, kept on this device for the thread to show.
  thumbs_kept: {
    keep: (request_id: string, pictures: readonly CropDraft[], frame?: string) => Promise<void>
    forget: (request_id: string) => void
  }

  // The message's video, which must have arrived before the message goes.
  film: Pick<Film, 'arriving' | 'frame_of' | 'film_of'>
}

// What a message made beside the field needs of the chat it goes to, on screen or not.
type AsideFlight = {
  props: Pick<ComposerProps, 'session' | 'online' | 'linked' | 'editor' | 'viewing_context'> & {
    chat: Pick<Chat, 'refresh'>
  }
  slot: Slot
}

// What the message box shows as held for its message. A message on its way is in the thread, and
// has left the box; where there is no thread over it, on Home, it stays to be seen and let go of.
export function held_shown(
  composer: Pick<Composer, 'crop' | 'crops' | 'voice' | 'video' | 'pending'>, threadless = false,
) {
  const { crop, crops, voice, video } = composer
  const own = { pictures: pictures_of({ crop, crops }), voice, video }
  if (!threadless || composer.pending === null) return own

  const { pending } = composer
  assert(pending.request_id !== '', 'what is on its way is a request')
  return {
    pictures: crop ? own.pictures : pictures_of(pending),
    voice: voice ?? pending.voice,
    video: video ?? pending.video,
  }
}

// A pinned selection is a complete message even without words or a live editor selection.
export function composer_ready(composer: Composer, props: ComposerProps): boolean {
  const { online, linked } = props
  const words = composer.text.trim() !== ''
  const held = !!composer.crop || !!composer.voice || !!composer.video || !!composer.selection
  return (
    linked &&
    online &&
    props.chat.items !== null &&
    !props.chat.denied &&
    composer.readable &&
    !composer.busy &&
    composer.pending === null &&
    composer.film.arriving === null &&
    (held || words)
  )
}

// The words in the field, saved as a request before a byte is sent, then sent once. Lines made
// elsewhere, such as the takes from the canvas, may lead the words, and go with all the field
// holds. Says what came of it, or nothing where no request was made.
async function composer_send(flight: Flight, lead?: string): Promise<Outcome | null> {
  const { props, slot } = flight
  const { online, linked, session } = props
  const current = slot.view.draft

  if (!online || !linked || slot_phase(slot) !== 'editing') return null

  // A recording or takes may be sent while a video is still on its way: they wait for it.
  if (flight.film.arriving !== null) {
    slot_set(slot, { refusal: film_waiting[flight.film.arriving.state] })
    return null
  }

  let request: Send

  try {
    const { text, selection, crop, voice, crops, video } = current
    // The thumbs pressed so far go with the words, before them.
    const yes = yes_held_lines(session, yes_open(flight))
    const typed = yes === '' ? text : words_join(yes, text.trim())
    const said = lead === undefined ? typed : words_join(lead, typed.trim())
    const words = lane_addressed(said, props.chat.agents, props.lane)
    request = send_prepare(
      words,
      selection,
      crop,
      voice,
      crops,
      video,
      request_page(props.editor),
      props.viewing_context,
    )
    const at = words.length - typed.trim().length
    request = { ...request, yes_lines: yes === '' ? null : { at, text: yes } }
  } catch (error) {
    if (!(error instanceof SendError)) throw error

    slot_set(slot, { refusal: error.message })
    return null
  }

  // The request holds the pictures from here on: a device keeps one copy of each, not two.
  const own = { crop: undefined, crops: undefined, video: undefined }
  const held = { ...own, voice: undefined, strip: undefined }
  const sending = { ...current, ...held, pending: request }

  // Strict: a request that cannot be saved cannot be retried, so it is not sent.
  try {
    // A reload starts with a free field. The request owns every word already sent.
    slot_store(slot, { ...draft_empty, pending: request, chat: current.chat })
  } catch (error) {
    if (error instanceof AssertionError) throw error

    slot_set(slot, { refusal: 'This device cannot save the message. Nothing was sent.' })
    return null
  }

  slot_set(slot, { draft: sending, stored: true })
  const frame = request.video && flight.film.frame_of(request.video.sha256)
  // A GIF is remembered by its first frame, not by the picture of all of them its agent is given.
  const looks = pictures_of(request).map((one) => gif_shown(one)?.still ?? one)
  void flight.thumbs_kept.keep(request.request_id, looks, frame)
  const film = request.video ? flight.film.film_of(request.video.sha256) : null
  void media_keep(session, request.request_id, pictures_of(request), film)
  return composer_fly(flight, request, { kind: 'field', text: current.text })
}

const film_waiting = {
  arriving: 'The video is still on its way to the computer.',
  failed: 'The video did not arrive. Send it again, or remove it.',
} as const

// Whether the message led by these lines is the board's, or waits to be sent again.
async function composer_send_led(flight: Flight, lead: string): Promise<boolean> {
  const outcome = await composer_send(flight, lead)
  return outcome !== null && outcome.ok !== false
}

async function composer_retry(flight: Flight) {
  const { props, slot } = flight
  const pending = slot.view.draft.pending

  if (slot.view.busy || pending === null || !props.linked || !props.online) return

  await composer_fly(flight, pending, { kind: 'retry' })
}

// The person lets the message that waits go: as far as this device knows it was never sent.
// What it held comes back to the field, as a refusal brings it, before what was written since,
// so nothing is lost. Should the board have it after all, its chat shows it.
function composer_discard(flight: Flight): void {
  const { slot, thumbs_kept } = flight
  const request = slot.view.draft.pending

  if (slot.view.busy || request === null) return

  const back = request_handed_back(slot.view.draft, request, request_words(flight, request))

  if (back === null) {
    return slot_set(slot, { refusal: 'Send or remove the new recording first.' })
  }

  slot_keep_synced(slot, back, { doubt: '', refusal: null }, slot.view.draft.text)
  thumbs_kept.forget(request.request_id)
  void media_forget(slot.session, request.request_id)
}

// The field once a request is handed back to it, with what was recorded while it was on its way
// after what it carried: two recordings are joined as one. Null where they cannot be.
export function request_handed_back(field: Draft, request: Send, words: string): Draft | null {
  const { voice, strip, ...rest } = field

  if (!voice || field.aside) return request_returned(field, request, words)

  const back = request_returned(rest, request, words)

  if (!back.voice) return { ...draft_voiced(back, voice), strip }

  const [before, after] = [voice_strip(back.voice, undefined), voice_strip(voice, strip)]
  const whole = voice_joined(back.voice, voice, [...before.levels, ...after.levels])
  return whole && draft_voiced(back, whole)
}

// A request's words as they were typed, less the thumb lines recorded when it was made: sent
// in a chat of several, they went with its agent's name first, and come back without it.
function request_words(flight: Flight, request: Send): string {
  const { lane, chat } = flight.props
  const entries = thread_entries(
    chat.items ?? [],
    composer_locals(flight.slot.view.sent, null, false, ''),
    null,
    chat.messages,
    chat.members,
    chat.asked,
  )
  const rooms = chat_rooms(entries, chat.members, reads_none)
  const names = chat_named(chat.members, rooms)
  const lane_names = room_open(rooms, lane)?.names ?? []
  const words = lane_words(request.text ?? '', names, lane_names)
  const lines = request.yes_lines
  const text = request.text
  if (lines === null || text === undefined) return words

  if (lines !== undefined) {
    return lines_removed(words, words.length - (text.length - lines.at), lines.text)
  }

  const open = yes_open(flight)
  if (open === null) return words

  if (flight.slot.view.draft.aside) {
    return (yes_replied(open.asks, words)?.rest) ?? words
  }

  const held = yes_reply(open.asks, yes_held(flight.props.session, open))
  if (held !== '') {
    const at = words.indexOf(held)
    if (at >= 0) return lines_removed(words, at, held)
  }

  if (text !== words) return (yes_replied(open.asks, words)?.rest) ?? words
  return words
}

function lines_removed(words: string, at: number, lines: string): string {
  if (at < 0 || !words.startsWith(lines, at)) return words

  const before = words.slice(0, at)
  const after = words.slice(at + lines.length)
  const back = after.startsWith('\n\n')
    ? before + after.slice(2)
    : after === '' && before.endsWith('\n\n')
      ? before.slice(0, -2)
      : before + after
  return back.trim()
}

// The questions that wait in the chat the field writes in, past whatever this device has had
// confirmed there. A request still pending is not a reply yet.
function yes_open({ props, slot }: Pick<Flight, 'props' | 'slot'>): YesOpen | null {
  if (props.chat.items === null) return null

  return yes_chat(props.chat, composer_locals(slot.view.sent, null, false, ''), props.lane).open
}

// Yes to all an answer asks, sent beside the field: what is being written there stays.
// Refused, the field says why, and the thumb is there to press again.
const composer_yes = (flight: Flight, open: YesOpen, picks: YesPicks) =>
  composer_reply(flight, yes_reply(open.asks, picks))

// An answer's questions answered beside the field, by thumbs or by a visual in it.
async function composer_reply(flight: Flight, reply: string): Promise<AsideOutcome> {
  const { agents } = flight.props.chat
  const text = lane_addressed(reply, agents, flight.props.lane)
  const yes_lines = reply === '' ? null : { at: text.length - reply.length, text: reply }
  const outcome = await composer_aside(
    flight,
    text,
    undefined,
    () => undefined,
    undefined,
    yes_lines,
  )

  if (outcome.kind === 'refused') slot_set(flight.slot, { refusal: outcome.message })

  return outcome
}

// What became of a message sent beside the field: the board has it, nobody knows yet and it
// waits above the field to be sent again, or it was refused and nothing happened.
export type AsideOutcome =
  | { readonly kind: 'sent' }
  | { readonly kind: 'waiting' }
  | { readonly kind: 'refused'; readonly message: string }

const aside_unreadable: Promise<AsideOutcome> = Promise.resolve({
  kind: 'refused',
  message: 'Cannot read this board’s draft. Check the chat before sending.',
})

// A complete message made elsewhere on the page, such as comments pinned to shapes, sent as
// the field's own are: saved as the one request before a byte leaves, then sent once. The
// field, and whatever is attached to it, are left as they were while it goes. `begun` is told
// the request's id before it is saved, so its maker can tell after a reload what became of it.
async function composer_aside(
  flight: AsideFlight,
  text: string,
  selection: Selection | undefined,
  begun: (request_id: string) => void,
  crop?: CropDraft,
  yes_lines?: YesLines | null,
): Promise<AsideOutcome> {
  const { props, slot } = flight
  const current = slot.view.draft

  if (slot_phase(slot) !== 'editing') {
    return { kind: 'refused', message: 'The last message is still being sent.' }
  }

  if (!props.online || !props.linked) return { kind: 'refused', message: 'Lost the computer.' }

  let request: Send

  try {
    request = send_prepare(
      text,
      selection,
      crop,
      undefined,
      undefined,
      undefined,
      request_page(props.editor),
      props.viewing_context,
    )
    request = { ...request, yes_lines: yes_lines ?? null }
  } catch (error) {
    if (error instanceof SendError) return { kind: 'refused', message: error.message }

    throw error
  }

  begun(request.request_id)
  const sending = { ...current, pending: request, aside: true as const }

  try {
    slot_store(slot, sending)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return { kind: 'refused', message: 'This device cannot save the message. Nothing was sent.' }
  }

  slot_keep(slot, sending)
  return composer_flown(flight, request, (outcome) => aside_told(flight, request, outcome))
}

function yes_words(request: Send): string {
  const lines = request.yes_lines
  return lines === null || lines === undefined ? '' : lines.text
}

function yes_refused_draft(draft: Draft, request: Send): Draft {
  const words = yes_words(request)
  if (words === '') return draft
  if (draft.text === words || draft.text.startsWith(`${words}\n\n`)) return draft

  const between = draft.text === '' ? '' : '\n\n'
  const text = `${words}${between}${draft.text}`
  return text.length > draft_length_max ? draft : { ...draft, text, yes_field: words }
}

function yes_settled_draft(draft: Draft, request: Send): Draft {
  const words = yes_words(request)
  if (words === '' || draft.yes_field !== words) return draft
  const between = `${words}\n\n`
  const { yes_field: _, ...rest } = draft
  if (rest.text === words) return { ...rest, text: '' }
  if (rest.text.startsWith(between)) return { ...rest, text: rest.text.slice(between.length) }
  return rest
}

function aside_told({ props, slot }: AsideFlight, request: Send, outcome: Outcome): AsideOutcome {
  const after = slot.view.draft
  assert(after.pending?.request_id === request.request_id, 'only its own request settles')

  if (outcome.ok === null) {
    slot_set(slot, { doubt: outcome.message })
    return { kind: 'waiting' }
  }

  const cleared = { ...after, pending: null, aside: undefined }

  if (outcome.ok === false) {
    const returned = { send: request, message: outcome.message }
    slot_keep_synced(slot, yes_refused_draft(cleared, request), { doubt: '', returned }, after.text)
    return { kind: 'refused', message: outcome.message }
  }

  const sent = { send: request, receipt: outcome.receipt }
  slot_keep_synced(
    slot, yes_settled_draft(cleared, request), { doubt: '', sent, returned: null }, after.text,
  )
  props.chat.refresh()
  return { kind: 'sent' }
}

// Retrying a pending request never takes the words now in the field, even when identical.
type Origin = { kind: 'field'; text: string } | { kind: 'retry' }

// One request of a chat in flight at a time. A second tap or key while it flies does nothing.
// Another chat's message goes on its own.
async function composer_fly(flight: Flight, request: Send, origin: Origin) {
  slot_set(flight.slot, { leaving: origin.kind === 'field' })
  return composer_flown(flight, request, (outcome) => {
    composer_settle(flight, request, outcome, origin)
    return outcome
  })
}

// The chat stays locked until its request has settled. A chat on screen is drawn again as soon
// as it changes, and the board's own copy of the request, read before its answer came, would
// otherwise settle it first: on 2026-12-14 that left the sent words in the field.
async function composer_flown<T>(
  { props, slot }: AsideFlight,
  request: Send,
  settle: (outcome: Outcome) => T,
): Promise<T> {
  assert(slot_phase(slot) === 'pending', 'one saved request of a chat flies at a time')
  assert(slot.view.draft.pending?.request_id === request.request_id, 'send the saved request')
  slot_set(slot, { busy: true, refusal: null })

  try {
    return settle(await request_fly(props.session, request))
  } finally {
    slot_set(slot, { busy: false, leaving: false })
    slot_release(slot)
  }
}

// `ok: null` means nobody knows whether the Mac has the request: it stays, to be sent again.
async function request_fly(session: string, request: Send): Promise<Outcome> {
  try {
    return await send_event(session, request)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    const message = error instanceof SendError ? error.message : unconfirmed_detail
    return { ok: null, message }
  }
}

export const unconfirmed_detail = 'No confirmation. Send again to retry the same message.'

// What the Mac's answer leaves. Confirmed: the request is the board's, the field is cleared of
// the words it sent, and the sketch comes off. Refused: nothing happened, and the words go
// back into the field. Unknown: the request waits above the field, and the field is free.
function composer_settle(flight: Flight, request: Send, outcome: Outcome, origin: Origin) {
  const { slot, props } = flight
  const current = slot.view.draft
  assert(current.pending?.request_id === request.request_id, 'only its own request settles')

  if (current.aside) return aside_settle(flight, request, outcome)

  const from_field = origin.kind === 'field'
  const sent_from_field = from_field && current.text === origin.text
  const selection = from_field ? undefined : current.selection

  // The message stays the chat's it was written in.
  const chat = current.chat === undefined ? {} : { chat: current.chat }

  if (outcome.ok === true) {
    const text = sent_from_field ? '' : current.text
    const sent = { send: request, receipt: outcome.receipt }
    const { voice, strip } = current
    const next = { voice, strip, ...chat }
    const yes_field = text === '' ? undefined : current.yes_field
    const cleared = {
      text,
      selection,
      include_sketch: false,
      pending: null,
      ...next,
      ...(yes_field !== undefined && { yes_field }),
    }
    slot_keep_synced(slot, cleared, { sent, doubt: '' }, sent_from_field ? current.text : null)
    props.chat.refresh()
    return
  }

  if (outcome.ok === false) {
    // From the field the words never left it. From above it, they are put back before what
    // has been written since, so nothing is lost.
    const back = from_field ? '' : request_words(flight, request)
    const field = from_field ? current : { ...current, selection: undefined }
    const returned = request_handed_back(field, request, back)

    // It cannot come back beside what has been recorded since: it waits above the field.
    if (returned === null) return slot_set(slot, { doubt: outcome.message })

    slot_keep_synced(slot, returned, { refusal: outcome.message }, current.text)
    flight.thumbs_kept.forget(request.request_id)
    void media_forget(slot.session, request.request_id)
    return
  }

  const held = { crop: undefined, crops: undefined, video: undefined }
  const text = sent_from_field ? '' : current.text
  const left = { ...current, ...held, text, selection, preview: undefined }
  slot_keep_synced(slot, left, { doubt: outcome.message }, sent_from_field ? current.text : null)
}

// A request made beside the field, sent again from the chat. The field keeps its own words and
// attachment. Refused, a take stays waiting to be sent again; a Yes goes into the field once,
// and a later Yes that goes takes it away. Anything else goes back to its maker.
export function aside_settle({ slot, props }: AsideFlight, request: Send, outcome: Outcome) {
  const current = slot.view.draft
  assert(current.aside === true, 'only a request made beside the field settles here')

  if (outcome.ok === null) return slot_set(slot, { doubt: outcome.message })

  const cleared = { ...current, pending: null, aside: undefined }

  if (outcome.ok === false) {
    if (takes_named(request.text).length > 0) {
      return slot_keep(slot, current, { doubt: outcome.message, returned: null })
    }
    const returned = { send: request, message: outcome.message }
    return slot_keep_synced(
      slot, yes_refused_draft(cleared, request), { doubt: '', returned }, current.text,
    )
  }

  const sent = { send: request, receipt: outcome.receipt }
  slot_keep_synced(
    slot, yes_settled_draft(cleared, request), { doubt: '', sent, returned: null }, current.text,
  )
  props.chat.refresh()
}

// Yes to the one question of an answer, from Home, where its chat is not on screen. The chat is
// read first: the answer may have been replied to since, or its agent have left.
export async function yes_from_afar(
  session: string, answer: string, who: string | null,
): Promise<AsideOutcome> {
  const said = await chat_fetch(session, null, AbortSignal.timeout(yes_read_ms)).catch(() => null)

  if (said === null || 'denied' in said) return yes_refused('Lost the computer.')

  const chat = chat_news(null, said)

  if (chat === null) return yes_refused('Lost the computer.')

  const { members } = chat

  if (who !== null && !members.some((one) => one.label === who)) {
    return yes_refused(`${who} has left this chat.`)
  }

  const entries = thread_entries(chat.items ?? [], [], null, chat.messages, members, chat.asked)
  const member = who === null ? undefined : members.find((one) => one.label === who)
  const chosen = member === undefined ? null : lane_named(members, member_chat(member))
  const lane = lane_open(chat_rooms(entries, members, reads_none), members, chosen)
  const slot = slot_get(session, composer_chat(lane, members))
  const { open } = yes_chat(chat, composer_locals(slot.view.sent, null, false, ''), lane)

  if (
    open?.key !== answer ||
    open.asks.length !== 1 ||
    open.asks[0]!.choices !== undefined ||
    open.drawn?.[0]?.free
  ) {
    slot_release(slot)
    return yes_refused('This was answered already.')
  }

  const reply = yes_reply(open.asks, [0])
  const text = lane_addressed(reply, chat.agents, lane)
  const yes_lines = { at: text.length - reply.length, text: reply }
  const there = { session, online: true, linked: true, editor: null, chat: { refresh: () => {} } }
  const outcome = await composer_aside(
    { props: there, slot },
    text,
    undefined,
    () => undefined,
    undefined,
    yes_lines,
  )
  slot_release(slot)
  return outcome
}

const yes_read_ms = 15_000
const yes_refused = (message: string): AsideOutcome => ({ kind: 'refused', message })

function words_join(earlier: string, later: string): string {
  const joined = earlier === '' || later === '' ? earlier + later : `${earlier}\n\n${later}`
  assert(joined.length <= draft_length_max, 'handed-back words fit the draft')
  return joined
}
