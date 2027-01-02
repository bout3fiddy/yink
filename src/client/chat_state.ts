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
import { yes_chat, yes_held, yes_held_lines, yes_opens, type YesOpen } from './chat_yes'
import { yes_replied, yes_reply, type YesPicks } from '../shared/answer_yes'
import { takes_named, takes_text } from '../shared/take'
import type { Selection } from '../shared/chat_selection'
import type { CropDraft } from '../shared/chat_crop'
import { use_thumbs } from './picture_thumbs'
import { gif_shown } from './gif_held'
import { media_forget, media_keep } from './media_kept'
import { voice_joined, voice_strip } from './voice_kept'
import { film_at, use_film, type Film, type FilmLanded } from './chat_film'
import {
  board_draft_split,
  draft_homes,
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

  readonly asked?: readonly AskedItem[]
  readonly agents: readonly string[]

  readonly listening: readonly string[]
  readonly sleeping?: readonly string[]
  readonly answers_count: number
  readonly denied: boolean

  readonly startable: readonly string[]
  readonly starting: string | null

  readonly started?: string

  readonly crew: readonly string[]
  readonly members: Joined

  readonly thinking: Readonly<Record<string, ThinkingShown>>

  readonly gauges: Readonly<Record<string, AgentGauges>>
  readonly refresh: () => void
}

export function use_chat(session: string, linked: boolean, viewing: boolean): Chat {
  const [chat, chat_set] = useState<Omit<Chat, 'refresh'>>(chat_unread)
  const wake = useRef<() => void>(() => undefined)
  const readable = linked || viewing

  useLayoutEffect(() => {
    if (!readable) return

    const reader = chat_reader(session, linked, chat_set)
    wake.current = reader.run
    reader.run()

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

type Reader =
  | { phase: 'empty' | 'ended' }
  | { phase: 'reading' | 'restarting'; stop: AbortController }
  | { phase: 'waiting'; timer: number }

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

  const read = async (gone: AbortSignal): Promise<'news' | 'answered' | 'none'> => {
    const { here, roster } = keys_shown(shown)
    const chat = window.document.hidden ? null : await ask(session, since, gone, here, roster, away)

    if (reader.phase === 'ended' || chat === null) return 'none'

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

const chat_poll_pause_ms = 50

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

function thinking_read(said: unknown): Record<string, ThinkingShown> {
  if (typeof said !== 'object' || said === null || Array.isArray(said)) return {}

  const entries = Object.entries(said).slice(0, agents_thinking_max)
  const whole = entries.filter(([id, one]) => member_id_valid(id) && thinking_shown_valid(one))
  assert(whole.length <= agents_thinking_max, 'a few agents think on a board')
  return Object.fromEntries(whole)
}

const agents_thinking_max = 64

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

export function use_chat_read(
  session: string, chat: Chat, viewing: boolean, lane: string | null, can_read = true,
) {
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
    if (!loaded || !can_read) return

    const seen_now = viewing && (!follow_hub.active() || visible)
    const chat_on = lane === null ? null : lane_chat(joined, lane)
    const migrated = reads_by_chat(reads, joined)
    const advanced = reads_advanced(migrated, chat.answers_count, seen_now, chat_on)
    const entries = thread_entries(chat.items ?? [], [], advanced.all, chat.messages, joined)
    const next = reads_compact(advanced, entries, joined, chat.answers_count)

    if (next !== reads) {
      reads_set(next)
      reads_store(session, next)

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
    can_read,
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

type LaneSelection =
  | { phase: 'selected' }
  | { phase: 'waiting'; crew: readonly string[]; at_ms: number; there?: true }

const started_there = new Map<string, LaneSelection>()

type Waiting = Extract<LaneSelection, { phase: 'waiting' }>

function crew_new({ crew, there }: Waiting, chat: ChatShown): string | undefined {
  return chat.crew.find((name) => !crew.includes(name) && (!there || name === chat.started))
}

export function chat_start_follow(board: string, crew: readonly string[]): void {
  started_there.set(board, { phase: 'waiting', crew, at_ms: Date.now(), there: true })
}


type ChatSurface = 'board' | 'sheet'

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

  use_lane_kept(session, surface, kept, chosen_set)
  useEffect(() => {
    if (surface === 'sheet') return
    return follow_hub.on_place((place) => {
      if (place.board === session && place.lane !== null) lane_keep(place.lane)
    })
  }, [session, lane_keep, surface])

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

export function chat_lane_keep(session: string, name: string): void {
  mark_set(lane_key(session), name)
  for (const listener of lane_kept_listeners) listener(session, name)
}

const follow_ms_max = 120_000

export function lane_stored(session: string): string | null {
  return mark_get(lane_key(session))
}

const thumbs_store = () => window.localStorage

const film_landed: FilmLanded = (session, chat, video) =>
  slot_update(session, chat, (draft) => draft_filmed(draft, video))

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

  lane: string | null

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

  linked_asking?: boolean

  starts_on?: StartsOn

  chats?: readonly string[]
}

export type StartsOn = {
  readonly board: string
  readonly title: string

  readonly opened: () => void
}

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
  const anchored = new Set(members.map(member_chat))
  for (const item of items ?? []) {
    const chat = chat_of(all, item.claim, item.text)
    if (chat !== null) anchored.add(chat)
  }
  for (const said of messages) {
    const chat = chat_of(all, said.author, null)
    if (chat !== null) anchored.add(chat)
  }
  const asked = chat.asked?.filter((one) => {
    if (one.at !== undefined) return kept(chat_named(one.by, one.by_chat))
    if (one.from !== undefined) return kept(chat_named(one.to, one.to_chat))
    const asked_to = chat_named(one.to, one.to_chat)
    if (kept(asked_to)) return true
    const asked_by = chat_named(one.by, one.by_chat)
    return asked_by !== null && anchored.has(asked_by)
  })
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

export function use_board_chat(props: BoardChatProps, surface: ChatSurface) {
  const { session, linked, viewing } = props
  const live = use_chat(session, linked, viewing)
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
  const can_read = !chats || lane !== null
  const { read_seq, reads, unread } = use_chat_read(session, chat, viewing, lane, can_read)
  const composer_props = { ...props, chat: shown, lane }
  const composer = use_composer(composer_props)
  const asking = props.linked_asking === true && props.online
  const present = asking ? null : agents_present(shown, linked, props.online)
  const refresh = chat.refresh
  const stop = useCallback(
    (id: string, along?: readonly string[]) =>
      void event_stop(session, id, along).then(refresh, refresh),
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

export type AgentActions = {
  start: (
    agent: string,
    chat?: string,
    model?: string,
    effort?: Effort,
    about?: WorkflowAbout,
  ) => Promise<AgentOutcome>
  end: (agent: string) => Promise<AgentOutcome>
  choose: (id: string, key: string, choice: number) => Promise<AgentOutcome>

  models: () => Promise<Record<string, Thinkers> | null>

  think: (member: string, effort: Effort) => Promise<AgentOutcome>

  start_place?: string
}

export type AgentOutcome = 'done' | 'refused' | 'unpaired' | 'changed'

function use_agent_actions(
  session: string,
  refresh: () => void,
  follow: () => void,
  starts_on?: StartsOn,
): AgentActions {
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

export function agents_present(chat: Chat, linked: boolean, online: boolean): boolean | null {
  if (!online || !linked || chat.denied) return false

  if (chat.items === null) return null

  return chat.listening.length > 0
}

export type Composer = ReturnType<typeof use_composer>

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
  const send_led = (lead: string | readonly string[], at?: string | null) => {
    const target = at === undefined ? slot.chat : at ?? undefined
    const lane =
      at === undefined ? props.lane : at === null ? null : lane_named(props.chat.members, at)
    const to = at === undefined ? props : { ...props, lane }
    const text = typeof lead === 'string' ? lead : takes_text(lead)
    const film = film_at(session, target)
    return composer_send_led({ ...flight, props: to, slot: slot_get(session, target), film }, text)
  }
  const retry = () => void composer_retry(flight)
  const discard = () => composer_discard(flight)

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
  const text = busy && view.leaving ? '' : view.draft.text
  const shown = { ...view.draft, text, readable, stored, busy, refusal, locals, returned, thumbs }
  return { ...shown, at: on, film, ...acts, ...carried }
}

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

function composer_carry(props: ComposerProps, slot: Slot, name: string, words: string): boolean {
  if (slot.view.busy || words.length > draft_typing_length_max) return false

  const known = props.chat.members.some((who) => who.label === name)
  const to = known ? composer_chat(name, props.chat.members) : undefined

  if (to === undefined || to === slot.chat) {
    composer_change(slot, words)
    return true
  }

  const there = slot_get(slot.session, to)
  const held = there.view.draft.text
  const phase = slot_phase(there)
  const free = phase === 'editing' || phase === 'pending'
  const room = free && held.length + 2 + words.length <= draft_typing_length_max

  if (room) {
    composer_change(slot, '')
    composer_change(there, words_join(held, words))
  }

  slot_release(there)
  return room
}

function use_board_split({ session, chat }: ComposerProps, on: string | undefined) {
  const heard = chat.items !== null
  const board = use_slot(session, undefined)
  const homes = on === undefined ? null : draft_homes(board.view.draft, chat.members, on)
  const message = use_slot(session, homes?.message ?? undefined)
  const request = use_slot(session, homes?.request ?? undefined)
  const opening = use_slot(session, on)
  const joined = useRef(chat.members)
  joined.current = chat.members
  useEffect(() => {
    if (on !== undefined && heard) board_draft_split(session, joined.current, on)
  }, [
    session,
    on,
    heard,
    board.view,
    message.view,
    request.view,
    opening.view,
    homes?.message,
    homes?.request,
  ])
}

function composer_carried(
  slot: Slot,
  editable: () => boolean,
  keep: (next: Draft) => void,
  film_drop: () => void,
) {
  const attach = (fields: Pick<Draft, 'selection' | 'preview'>) => {
    if (!editable()) return

    if (fields.selection) film_drop()

    keep(draft_attached(slot.view.draft, fields))
  }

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
  const voice_set = (voice: Draft['voice']) => {
    if (slot.view.readable) keep(draft_voiced(slot.view.draft, voice))
  }

  const video_set = (video: VideoRef | undefined) => {
    const next = draft_filmed(slot.view.draft, video)

    if (next !== null) keep(next)
  }
  return { attach, picture_add, picture_remove, voice_set, video_set }
}

function draft_attached(draft: Draft, fields: Pick<Draft, 'selection' | 'preview'>): Draft {
  const { selection, preview } = fields
  const voice = selection ? undefined : draft.voice
  const video = selection ? undefined : draft.video
  return { ...draft, selection, preview, crop: undefined, crops: undefined, voice, video }
}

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

const draft_typing_length_max = 16384
assert(draft_typing_length_max + 2 + 8000 <= draft_length_max, 'handed-back words always fit')

function use_pending_settled(items: readonly ChatItem[] | null, slot: Slot) {
  const { busy } = slot.view
  const pending = slot.view.draft.pending?.request_id ?? null
  const sent = slot.view.sent?.send.request_id ?? null
  const seen = useRef<string | null>(null)
  useEffect(() => {
    if (items === null) {
      if (sent !== null) slot_set(slot, { sent: null })
      return
    }

    const shown = (request_id: string) =>
      items.some((item) => item.request_id === request_id)
    if (pending !== null && shown(pending)) seen.current = pending

    if (sent !== null && (sent === seen.current || shown(sent))) {
      slot_set(slot, { sent: null })
    }
    if (busy || slot.view.draft.pending?.request_id !== pending) return

    if (pending !== null && shown(pending)) {
      const request = slot.view.draft.pending!
      const cleared = { ...slot.view.draft, pending: null, aside: undefined }
      slot_keep_synced(slot, yes_settled_draft(cleared, request), { doubt: '' })
    }
  }, [items, busy, pending, sent, slot])
}

type Flight = {
  props: ComposerProps
  slot: Slot

  thumbs_kept: {
    keep: (request_id: string, pictures: readonly CropDraft[], frame?: string) => Promise<void>
    forget: (request_id: string) => void
  }

  film: Pick<Film, 'arriving' | 'frame_of' | 'film_of'>
}

type AsideFlight = {
  props: Pick<ComposerProps, 'session' | 'online' | 'linked' | 'editor' | 'viewing_context'> & {
    chat: Pick<Chat, 'refresh'>
  }
  slot: Slot
}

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

async function composer_send(flight: Flight, lead?: string): Promise<Outcome | null> {
  const { props, slot } = flight
  const { online, linked, session } = props
  const current = slot.view.draft

  if (!online || !linked || slot_phase(slot) !== 'editing') return null

  if (flight.film.arriving !== null) {
    slot_set(slot, { refusal: film_waiting[flight.film.arriving.state] })
    return null
  }

  let request: Send

  try {
    const { text, selection, crop, voice, crops, video } = current
    const yes = yes_held_lines(session, yes_open(flight))
    const marked = yes === '' ? null : yes_marked_rest(text, current.yes_field)
    const typed = yes === '' ? text : words_join(yes, marked ?? text.trim())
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

  const own = { crop: undefined, crops: undefined, video: undefined }
  const held = { ...own, voice: undefined, strip: undefined }
  const sending = { ...current, ...held, pending: request }

  try {
    slot_store(slot, { ...draft_empty, pending: request, chat: current.chat })
  } catch (error) {
    if (error instanceof AssertionError) throw error

    slot_set(slot, { refusal: 'This device cannot save the message. Nothing was sent.' })
    return null
  }

  slot_set(slot, { draft: sending, stored: true })
  const frame = request.video && flight.film.frame_of(request.video.sha256)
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

export function request_handed_back(field: Draft, request: Send, words: string): Draft | null {
  const { voice, strip, ...rest } = field

  if (!voice || field.aside) return request_returned(field, request, words)

  const back = request_returned(rest, request, words)

  if (!back.voice) {
    if (back.selection !== undefined) return null
    return { ...draft_voiced(back, voice), strip }
  }

  const [before, after] = [voice_strip(back.voice, undefined), voice_strip(voice, strip)]
  const whole = voice_joined(back.voice, voice, [...before.levels, ...after.levels])
  return whole && draft_voiced(back, whole)
}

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

function yes_open({ props, slot }: Pick<Flight, 'props' | 'slot'>): YesOpen | null {
  if (props.chat.items === null) return null

  return yes_chat(props.chat, composer_locals(slot.view.sent, null, false, ''), props.lane).open
}

const composer_yes = (flight: Flight, open: YesOpen, picks: YesPicks) =>
  composer_reply(flight, yes_reply(open.asks, picks))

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

export type AsideOutcome =
  | { readonly kind: 'sent' }
  | { readonly kind: 'waiting' }
  | { readonly kind: 'refused'; readonly message: string }

const aside_unreadable: Promise<AsideOutcome> = Promise.resolve({
  kind: 'refused',
  message: 'Cannot read this board’s draft. Check the chat before sending.',
})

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

function yes_marked_rest(text: string, marked: string | null | undefined): string | null {
  if (marked === null || marked === undefined || marked === '') return null
  if (text === marked) return ''
  if (text.startsWith(`${marked}\n\n`)) return text.slice(marked.length + 2).trim()
  return null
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
    const draft = yes_refused_draft(request_returned(cleared, request, ''), request)
    slot_keep_synced(slot, draft, { doubt: '', returned }, after.text)
    return { kind: 'refused', message: outcome.message }
  }

  const sent = { send: request, receipt: outcome.receipt }
  slot_keep_synced(
    slot, yes_settled_draft(cleared, request), { doubt: '', sent, returned: null }, after.text,
  )
  props.chat.refresh()
  return { kind: 'sent' }
}

type Origin = { kind: 'field'; text: string } | { kind: 'retry' }

async function composer_fly(flight: Flight, request: Send, origin: Origin) {
  slot_set(flight.slot, { leaving: origin.kind === 'field' })
  return composer_flown(flight, request, (outcome) => {
    composer_settle(flight, request, outcome, origin)
    return outcome
  })
}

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

function composer_settle(flight: Flight, request: Send, outcome: Outcome, origin: Origin) {
  const { slot, props } = flight
  const current = slot.view.draft
  assert(current.pending?.request_id === request.request_id, 'only its own request settles')

  if (current.aside) return aside_settle(flight, request, outcome)

  const from_field = origin.kind === 'field'
  const sent_from_field = from_field && current.text === origin.text
  const selection = from_field ? undefined : current.selection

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
    const back = from_field ? '' : request_words(flight, request)
    const field = from_field ? current : { ...current, selection: undefined }
    const returned = request_handed_back(field, request, back)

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
    const draft = yes_refused_draft(request_returned(cleared, request, ''), request)
    return slot_keep_synced(slot, draft, { doubt: '', returned }, current.text)
  }

  const sent = { send: request, receipt: outcome.receipt }
  slot_keep_synced(
    slot, yes_settled_draft(cleared, request), { doubt: '', sent, returned: null }, current.text,
  )
  props.chat.refresh()
}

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
  const thread = yes_chat(chat, composer_locals(slot.view.sent, null, false, ''), lane)
  const open = yes_opens(thread).find((one) => one.key === answer) ?? null

  if (
    open === null ||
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
