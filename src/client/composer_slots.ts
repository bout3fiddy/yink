// The message being written in each chat of a board, as this device holds it, and what is being
// done with it: its words and what is attached, its one request not yet confirmed, whether that
// is on its way, and what the board said of it. Each chat has its own, so a message that waits
// in one chat never holds up another's. A composer holds none of it: it shows the chat it is
// given, and a request answered after the person has turned to another chat, or put the sheet
// away, settles in its own chat.

import { useCallback, useSyncExternalStore } from 'react'
import { assert, AssertionError } from '../shared/assert'
import { member_chat, member_label_valid } from '../shared/board_member'
import { chat_of, type Joined } from '../shared/board_news'
import {
  draft_chat_load,
  draft_chat_save,
  draft_empty,
  draft_yes_kept,
  draft_key,
  draft_length_max,
  draft_load,
  draft_save,
  draft_written,
  send_valid,
  type Draft,
  type DraftStores,
  type Receipt,
  type Send,
} from './chat_delivery'
import { event_kind_retired } from '../shared/whiteboard'
import { film_carried } from './chat_film'
import { follow_hub } from './follow_client'

export type SlotView = {
  readonly draft: Draft

  // Whether the chat's saved draft could be read. One that could not is never written over.
  readonly readable: boolean

  // Whether the last change could be saved on this device.
  readonly stored: boolean
  readonly busy: boolean

  // Its words are the field's own, still kept in the draft but already gone from the screen.
  readonly leaving: boolean
  readonly refusal: string | null

  // Why this device cannot tell whether the board has the request that waits.
  readonly doubt: string

  // The last request the board confirmed, until the chat shows it itself.
  readonly sent: { readonly send: Send; readonly receipt: Receipt } | null

  // A request made beside the field that the board refused: its maker takes it back.
  readonly returned: { readonly send: Send; readonly message: string } | null
}

export type Slot = {
  readonly session: string

  // The chat by its id; none for a board's one chat.
  readonly chat: string | undefined
  view: SlotView

  readonly watchers: Set<() => void>
}

// Busy spans the POST and its settlement. A local draft can already have
// lost its pending request when a subscriber reads during settlement.
export function slot_phase({ view }: Slot) {
  if (view.busy) return 'posting'
  if (!view.readable) return 'unreadable'
  return view.draft.pending === null ? 'editing' : 'pending'
}

export const stores: DraftStores = {
  get local() {
    return window.localStorage
  },
  get tab() {
    return window.sessionStorage
  },
}

// The chats a page holds: those on screen, and those with a request on its way. More than any
// page shows at once is let go, except one the device could not save: its draft is kept for
// the visit rather than lost, and another chat still opens.
const slots = new Map<string, Slot>()
const slots_max = 64

const slot_key = (session: string, chat: string | undefined) => `${session}\n${chat ?? ''}`

const view_initial = {
  stored: true,
  busy: false,
  leaving: false,
  refusal: null,
  doubt: '',
  sent: null,
  returned: null,
} as const

export function slot_get(session: string, chat: string | undefined): Slot {
  const key = slot_key(session, chat)
  const held = slots.get(key)

  if (held !== undefined) return held

  if (slots.size >= slots_max) slots_idle_drop()

  const { draft, readable } = draft_initial(session, chat)
  const view = { ...view_initial, draft, readable }
  const slot: Slot = { session, chat, view, watchers: new Set() }
  slots.set(key, slot)
  return slot
}

function slots_idle_drop(): void {
  for (const slot of [...slots.values()]) slot_release(slot)
}

// Words and attachments as they are with a recording put in, or taken out: shapes go without
// one, and so does the preview of shapes.
export function draft_voiced(draft: Draft, voice: Draft['voice']): Draft {
  const selection = voice ? undefined : draft.selection
  const preview = voice && !draft.crop ? undefined : draft.preview
  return { ...draft, selection, preview, voice, strip: undefined }
}

// A chat nobody shows and nothing is sent for is let go: its draft is on the device. One the
// device could not keep is held for the visit, or its recording would be gone.
export function slot_release(slot: Slot): void {
  const key = slot_key(slot.session, slot.chat)

  if (slot.watchers.size > 0 || slot_phase(slot) === 'posting' || !slot.view.stored) return
  if (slots.get(key) === slot) slots.delete(key)
}

export function slot_set(slot: Slot, change: Partial<SlotView>): void {
  slot.view = { ...slot.view, ...change }

  for (const watch of slot.watchers) watch()
}

const settled_max = 32
const settled_key = (session: string, chat: string) => `tldraw-sync.settled.${session}.${chat}`
const displaced_max = 32
const displaced_key = (session: string, chat: string) => `tldraw-sync.displaced.${session}.${chat}`

type Displaced = { send: Send; aside?: true }

function displaced_entry(value: unknown): Displaced | null {
  if (value === null || typeof value !== 'object') return null
  const item = value as Partial<Displaced> & Partial<Send>
  if (send_valid(item as Partial<Send>)) return { send: item as Send }
  if (item.send === undefined || !send_valid(item.send)) return null
  return { send: item.send, ...(item.aside === true && { aside: true as const }) }
}

function displaced_list(session: string, chat: string): Displaced[] {
  try {
    const raw = stores.local.getItem(displaced_key(session, chat))
    if (raw === null) return []

    const list: unknown = JSON.parse(raw)
    if (!Array.isArray(list)) return []
    const entries: Displaced[] = []
    for (const item of list) {
      const entry = displaced_entry(item)
      if (entry !== null) entries.push(entry)
    }
    return entries
  } catch {
    return []
  }
}

function displaced_save(
  session: string,
  chat: string,
  list: readonly Displaced[],
  strict: boolean,
): void {
  const key = displaced_key(session, chat)
  try {
    if (list.length === 0) stores.local.removeItem(key)
    else stores.local.setItem(key, JSON.stringify(list))
  } catch (error) {
    if (strict) throw error
  }
}

const draft_chat_key = (session: string, chat: string | undefined) =>
  chat === undefined ? draft_key(session) : `${draft_key(session)}.to.${chat}`

function draft_waiting(
  session: string,
  chat: string | undefined,
): { pending: Send; aside: true | undefined } | null {
  const key = draft_chat_key(session, chat)

  try {
    const raw = stores.local.getItem(key)
    if (raw === null) return null

    const { pending, aside } = JSON.parse(raw) as Partial<Draft>
    if (pending === null || pending === undefined) return null
    if (event_kind_retired(pending.kind) || !send_valid(pending)) return null
    if (settled_ids(session, chat ?? '').includes(pending.request_id)) return null

    return { pending, aside: aside === true ? true : undefined }
  } catch {
    return null
  }
}

function settled_ids(session: string, chat: string): string[] {
  try {
    const raw = stores.local.getItem(settled_key(session, chat))
    if (raw === null) return []

    const ids: unknown = JSON.parse(raw)
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

function settled_keep(session: string, chat: string, id: string): void {
  const ids = [...new Set([...settled_ids(session, chat), id])].slice(-settled_max)

  try {
    stores.local.setItem(settled_key(session, chat), JSON.stringify(ids))
  } catch {}
}

function draft_cleared(session: string, chat: string | undefined, draft: Draft): Draft {
  const pending = draft.pending
  if (pending === null || !settled_ids(session, chat ?? '').includes(pending.request_id)) {
    return draft
  }
  return { ...draft, pending: null, aside: undefined }
}

const slot_store_tries_max = 8

type StoreLook = { draft: string | null; settled: string | null; displaced: string | null }

function store_look(session: string, chat: string | undefined): StoreLook {
  try {
    return {
      draft: stores.local.getItem(draft_chat_key(session, chat)),
      settled: stores.local.getItem(settled_key(session, chat ?? '')),
      displaced: stores.local.getItem(displaced_key(session, chat ?? '')),
    }
  } catch {
    return { draft: null, settled: null, displaced: null }
  }
}

function store_look_same(one: StoreLook, two: StoreLook): boolean {
  return one.draft === two.draft && one.settled === two.settled && one.displaced === two.displaced
}

// Strict: throws where the device cannot keep it. Another tab may save the same chat between
// this store's read and its write: it reads again and decides anew, bounded.
export function slot_store(slot: Slot, draft: Draft): void {
  for (let turn = 0; turn < slot_store_tries_max; turn += 1) {
    const looked = store_look(slot.session, slot.chat)
    if (slot_store_once(slot, draft, looked)) return
  }
  throw Error('this chat kept changing while its draft was saved')
}

function slot_store_once(slot: Slot, draft: Draft, looked: StoreLook): boolean {
  const chat = slot.chat ?? ''
  const pending = draft.pending
  const waiting_draft = draft_waiting(slot.session, slot.chat)
  const waiting = waiting_draft?.pending ?? null
  const waiting_aside = waiting_draft?.aside
  const settled = settled_ids(slot.session, chat)
  const stale =
    pending !== null &&
    (settled.includes(pending.request_id) ||
      (slot.view.stored &&
        slot.view.draft.pending?.request_id === pending.request_id &&
        waiting?.request_id !== pending.request_id))
  const fresh =
    pending !== null &&
    !stale &&
    waiting !== null &&
    waiting.request_id !== pending.request_id &&
    !settled.includes(waiting.request_id)
  const keeping =
    waiting !== null && waiting.request_id !== pending?.request_id && (pending === null || stale)
  const clearing = pending === null ? (slot.view.draft.pending?.request_id ?? null) : null
  const own = clearing !== null && clearing !== waiting?.request_id ? clearing : null
  const settling =
    keeping &&
    !stale &&
    pending === null &&
    slot.view.draft.pending?.request_id === waiting?.request_id
  let displaced = displaced_list(slot.session, chat)

  if (!store_look_same(looked, store_look(slot.session, slot.chat))) return false

  if (fresh && pending !== null && waiting !== null) {
    displaced = displaced.filter(
      (entry) =>
        entry.send.request_id !== pending.request_id &&
        entry.send.request_id !== waiting.request_id,
    )
    if (displaced.length >= displaced_max) throw Error('too many waiting requests')
    displaced.push({ send: waiting, ...(waiting_aside === true && { aside: true as const }) })
    displaced_save(slot.session, chat, displaced, true)
  }

  let kept =
    stale || keeping
      ? {
          ...draft,
          pending: settling ? null : waiting,
          aside: settling ? undefined : waiting_aside,
        }
      : draft

  if (own !== null) {
    settled_keep(slot.session, chat, own)
    displaced = displaced.filter((entry) => entry.send.request_id !== own)
  }

  if (settling && waiting !== null) {
    const taken = displaced_take(displaced, waiting.request_id, settled)
    displaced = taken.displaced
    kept = { ...kept, pending: taken.restored?.send ?? null, aside: taken.restored?.aside }
  }

  if (slot.chat === undefined) draft_save(slot.session, stores, kept)
  else draft_chat_save(slot.session, stores, { ...kept, chat: slot.chat })

  if (settling && waiting !== null) settled_keep(slot.session, chat, waiting.request_id)
  if (own !== null || settling) displaced_save(slot.session, chat, displaced, false)
  return true
}

function displaced_take(
  list: readonly Displaced[],
  request_id: string,
  settled: readonly string[],
): { displaced: Displaced[]; restored: Displaced | undefined } {
  const displaced = list.filter((entry) => entry.send.request_id !== request_id)
  let restored = displaced.pop()
  while (restored !== undefined && settled.includes(restored.send.request_id)) {
    restored = displaced.pop()
  }
  return { displaced, restored }
}

// Lenient: a change is kept for this visit even when the device cannot save it. What else it
// changes on screen changes with it. Words changed here are also sent to the other devices,
// unless the change itself came from one of them.
export function slot_keep(
  slot: Slot,
  draft: Draft,
  also: Partial<SlotView> = {},
  follow = true,
): void {
  const before = slot.view.draft.text
  const kept = draft_yes_kept(slot.chat === undefined ? draft : { ...draft, chat: slot.chat })
  const saved = save_for_visit(slot, kept)
  slot_set(slot, { ...also, draft: kept, stored: saved === 'saved' })
  if (follow && kept.text !== before) {
    follow_hub.push_draft(slot.session, slot.chat ?? null, kept.text)
  }
}

// Device storage gets one bounded attempt to reclaim space in draft_stored.
// A POST uses slot_store directly. It cannot proceed with a volatile draft.
function save_for_visit(slot: Slot, draft: Draft) {
  try {
    slot_store(slot, draft)
    return 'saved'
  } catch (error) {
    if (error instanceof AssertionError) throw error
    return 'volatile'
  }
}

// The chat's message as a composer shows it, and kept as it changes.
export function use_slot(session: string, chat: string | undefined): Slot {
  const watch = useCallback(
    (changed: () => void) => {
      const slot = slot_get(session, chat)
      slot.watchers.add(changed)
      return () => {
        slot.watchers.delete(changed)
        slot_release(slot)
      }
    },
    [session, chat],
  )
  useSyncExternalStore(watch, () => slot_get(session, chat).view)
  return slot_get(session, chat)
}

// A change to a chat's message made from elsewhere: a video that arrives, words typed on another
// device. Null changes nothing. The chat's draft is read for it when no composer shows it.
export function slot_update(
  session: string,
  chat: string | undefined,
  change: (draft: Draft, phase: ReturnType<typeof slot_phase>) => Draft | null,
  follow = true,
): void {
  const slot = slot_get(session, chat)
  const phase = slot_phase(slot)
  const next = phase !== 'unreadable' ? change(slot.view.draft, phase) : null

  if (next !== null) slot_keep(slot, next, {}, follow)

  slot_release(slot)
}

// Words kept for a chat when a send from outside its composer (such as Home quick chat) did not
// reach the board: appended after any unsent words while keeping any waiting request and
// attachments intact.
export function slot_text_append(
  session: string,
  chat: string | undefined,
  words: string,
): void {
  if (words === '') return

  slot_update(session, chat, (draft) => {
    const between = draft.text === '' ? '' : '\n\n'
    const text = `${draft.text}${between}${words}`

    if (text.length > draft_length_max) return null

    return { ...draft, text }
  })
}

// A pending request and a new field may have exactly the same words. Loading
// never infers which one was sent from the text. Leave unreadable drafts alone.
function draft_initial(session: string, chat: string | undefined) {
  const empty = chat === undefined ? draft_empty : { ...draft_empty, chat }

  try {
    const draft =
      chat === undefined ? draft_load(session, stores) : draft_chat_load(session, stores, chat)
    return { draft: draft_cleared(session, chat, draft), readable: true }
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return { draft: empty, readable: false }
  }
}

// Words typed in a chat on another device, for the same chat here. A chat whose request waits
// keeps its own words. On first reading, an empty draft from afar never clears one here: a
// reload may have come before this device's last words went.
export function draft_remote_apply(
  session: string,
  chat: string | null,
  text: string,
  initial = false,
): void {
  if (initial && text === '') return

  if (text.length > draft_length_max || (chat !== null && !member_label_valid(chat))) return

  const slot = slot_get(session, chat ?? undefined)
  const phase = slot_phase(slot)
  const draft = slot.view.draft
  const changed = draft.text !== text
  const marked = typeof draft.yes_field === 'string'
  if (phase !== 'unreadable' && (phase === 'editing' || (!changed && marked))) {
    if (changed) follow_hub.cancel_draft(session, chat)
    if (changed || marked) slot_keep(slot, { ...draft, text, yes_field: null }, {}, false)
  }
  slot_release(slot)
}

// Where each part of the board's one draft belongs, as a page kept it before each chat kept its
// own, now that the board has several chats: the message in the chat it was written in, and the
// request in the chat its words name, else in the message's. Written before the board had
// several chats, both are its first chat's. Null for a part that is not there.
export function draft_homes(board: Draft, joined: Joined, opening: string) {
  assert(member_label_valid(opening), 'a chat is named by its id')
  const first = joined[0] === undefined ? opening : member_chat(joined[0])
  const written_in = board.chat ?? first
  const named = board.pending === null ? null : chat_of(joined, undefined, board.pending.text)
  const home = (chat: string) => (member_label_valid(chat) ? chat : opening)
  return {
    message: draft_written(board) ? home(written_in) : null,
    request: board.pending === null ? null : home(named ?? written_in),
  }
}

// The board's one draft from an earlier page, given out to the chats it belongs to once the
// board has several. A part whose chat cannot take it stays where it is, to be shown when the
// board has one chat again. A draft that cannot be read, or whose request flies, is left alone.
export function board_draft_split(session: string, joined: Joined, opening: string): void {
  const board = slot_get(session, undefined)
  const draft = board.view.draft
  const quiet = board.view.readable && !board.view.busy
  const held = draft_written(draft) || draft.pending !== null

  if (!quiet || !held) {
    if (quiet && !held) film_carried(session, opening)
    return slot_release(board)
  }

  let moved = false
  let carried = false
  const homes = draft_homes(draft, joined, opening)
  if (homes.message !== null) {
    const home = slot_get(session, homes.message)
    const base = slot_stored_draft(home)
    const joined =
      base !== null && pending_same(base, home.view.draft) ? message_joined(base, draft) : null
    const left = draft.pending === null ? draft_empty : {
      ...draft_empty, chat: draft.chat, pending: draft.pending, aside: draft.aside,
    }

    if (joined !== null && base !== null && move_part(board, left, home, joined, base)) {
      film_carried(session, homes.message)
      carried = true
      follow_hub.push_draft(session, homes.message, home.view.draft.text)
      moved = true
    }
    slot_release(home)
  }

  if (homes.request !== null) {
    const home = slot_get(session, homes.request)
    const base = slot_stored_draft(home)
    if (base !== null && base.pending === null && home.view.draft.pending === null) {
      const next = { ...base, pending: draft.pending, aside: draft.aside }
      const left = { ...board.view.draft, pending: null, aside: undefined }
      if (move_part(board, draft_written(left) ? left : draft_empty, home, next, base)) moved = true
    }
    slot_release(home)
  }

  if (!carried && homes.message === null) film_carried(session, opening)
  const emptied = moved && board.view.draft.text === ''
  slot_release(board)
  if (emptied) follow_hub.push_draft(session, null, '')
}

// The chat's draft as the device holds it, or null when it cannot be read: a stale view
// in memory never replaces what another tab saved there.
function slot_stored_draft(slot: Slot): Draft | null {
  const chat = slot.chat
  if (chat === undefined) return null

  try {
    return draft_cleared(slot.session, chat, draft_chat_load(slot.session, stores, chat))
  } catch (error) {
    if (error instanceof AssertionError) throw error
    return null
  }
}

function pending_same(one: Draft, two: Draft): boolean {
  return one.pending?.request_id === two.pending?.request_id
}

// Copy first. A quota failure must never lighten the source draft to make room
// for its copy. On a failed cleanup put the destination back before publishing.
function move_part(
  board: Slot,
  left: Draft,
  home: Slot,
  next: Draft,
  restore: Draft,
): boolean {
  assert(board.chat === undefined && home.chat !== undefined, 'a board draft moves to a chat')
  if (home.view.busy || !home.view.readable || !home.view.stored) return false
  const kept = { ...next, chat: home.chat }
  if (move_saved(board, left, home, kept, restore) !== 'moved') return false
  slot_set(board, { draft: left, stored: true })
  slot_set(home, { draft: kept, stored: true })
  return true
}

function move_saved(board: Slot, left: Draft, home: Slot, kept: Draft, restore: Draft) {
  try {
    const local = stores.local
    const strict = {
      tab: stores.tab,
      local: {
        getItem: (key: string) => local.getItem(key),
        setItem: (key: string, value: string) => local.setItem(key, value),
        removeItem: (key: string) => local.removeItem(key),
      },
    }
    draft_chat_save(home.session, strict, kept)
    try {
      draft_save(board.session, strict, left)
      return 'moved'
    } catch (error) {
      draft_chat_save(home.session, strict, restore)
      if (error instanceof AssertionError) throw error
      return 'rolled_back'
    }
  } catch (error) {
    if (error instanceof AssertionError) throw error
    // A failed copy or failed rollback leaves the original intact.
    return 'original_kept'
  }
}

// A message moved into a chat, after what the chat holds: its words after the chat's, and what
// it has attached where the chat has nothing attached. Null when the words would not fit.
export function message_joined(home: Draft, moved: Draft): Draft | null {
  const between = home.text === '' || moved.text === '' ? '' : '\n\n'
  const text = `${home.text}${between}${moved.text}`

  if (text.length > draft_length_max) return null

  const own = draft_written({ ...home, text: '' })
  if (own && draft_written({ ...moved, text: '' })) return null
  const attached = own ? home : moved
  const { selection, preview, crop, crops, voice, video } = attached
  return { ...home, text, selection, preview, crop, crops, voice, video }
}

// The field once a request is handed back to it, discarded or refused: the request's words
// before the field's, and what the request carried, unless the field holds something of its
// own (a request made beside it leaves the field's alone).
export function request_returned(field: Draft, request: Send, words: string): Draft {
  const own = draft_written({ ...field, text: '' })
  const carried = own ? field : { ...request, preview: request.selection && field.preview }
  const { selection, preview, crop, crops, voice, video } = carried
  const chat = field.chat === undefined ? {} : { chat: field.chat }
  const between = words === '' || field.text === '' ? '' : '\n\n'
  const text = `${words}${between}${field.text}`
  assert(text.length <= draft_length_max, 'handed-back words fit the draft')
  const returned = { ...draft_empty, ...chat, text, selection, preview, crop, crops, voice, video }
  if (field.yes_field === null) return { ...returned, yes_field: null }
  if (field.yes_field === undefined) return returned
  return draft_yes_kept({ ...returned, yes_field: field.yes_field })
}
