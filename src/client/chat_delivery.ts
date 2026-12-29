// What a pad sends to its board's chat and reads back from it. A draft and the one request not
// yet confirmed are kept for each chat of a board on this device, so a reload, a lost Mac or a
// closed tab loses no words and a retry is the same request, never a second one. Words alone
// never read shape content. Only an explicit Attach reads the records to pin the selection hash.

import type { WorkflowAbout } from '../shared/workflows'
import { voice_draft_valid, voice_ref_valid, type VoiceDraft } from '../shared/chat_voice'
import { voice_strip_valid, type VoiceStrip } from './voice_strip'
import { video_ref_valid, video_same, type VideoRef } from '../shared/chat_video'
import { agent_names_valid, presence_valid } from './agent_presence'
import { member_label_valid, member_valid } from '../shared/board_member'
import { thinkers_checked, type Effort, type Thinkers } from '../shared/agent_models'
import {
  crop_base64_max,
  crop_dimensions_valid,
  crop_fields_known,
  crop_ref_valid,
  pictures_base64_max,
  pictures_count_max,
  preview_valid,
  type CropDraft,
  type CropNamed,
} from '../shared/chat_crop'
import { page_generation, page_write, reply_unused } from './page_generation'
import { signal_within } from './signal_within'
import { picture_named } from './gif_held'
import { board_poll, held_fetch } from './held_fetch'
import type { Editor, TLShapeId } from 'tldraw'
import {
  selection_count_max,
  selection_equal,
  selection_read,
  selection_too_large,
  selection_valid,
  type Selection,
} from '../shared/chat_selection'
import { assert } from '../shared/assert'
import {
  agent_message_valid,
  agent_messages_max,
  asked_item_valid,
  chat_item_valid,
  listening_key_pattern,
  type ChatResponse,
} from '../shared/board_chat'
import { board_id_pattern, board_query } from '../shared/board_session'
import { chat_wait_ms, document_hash_pattern, path_status } from '../shared/constants'
import { document_hash } from '../shared/document_hash'
import {
  event_kind_retired,
  event_kinds,
  event_states,
  events_count_max,
  request_id_pattern,
  request_size_bytes_max,
  request_page_valid,
  request_text_valid,
  request_viewing_board_valid,
  whiteboard_path,
  whiteboard_protocol,
  type BoardEvent,
  type EventKind,
} from '../shared/whiteboard'

export type YesLines = {
  readonly at: number
  readonly text: string
}

// New requests never set include_sketch. A pending whole-sketch send from an old page may.
export type Send = {
  kind: EventKind
  request_id: string
  include_sketch: boolean
  sketch_hash?: string
  crop?: CropDraft
  crops?: CropDraft[]
  voice?: VoiceDraft

  // A video sent ahead to the board, which the request names.
  video?: VideoRef
  selection?: Selection
  text?: string

  // The page this device was on: the agent draws there.
  page?: string

  // Another board (and page) the person was viewing while sending to this chat.
  viewing_board?: string
  viewing_page?: string

  yes_lines?: YesLines | null
}

// Keep the legacy draft flag false on disk, so an old page never upgrades this to a board share.
export type Draft = {
  text: string
  include_sketch: boolean
  selection?: Selection
  preview?: string

  // The pictures held for the message: `crop` is the first and `crops` the rest, as sent.
  crop?: CropDraft
  crops?: CropDraft[]
  voice?: VoiceDraft

  // How that recording's strip was drawn, to show it again. Never sent.
  strip?: VoiceStrip

  // A video the board already holds, for the message to name.
  video?: VideoRef
  pending: Send | null

  // The pending request was made beside the field, which keeps its own words and attachment.
  aside?: true

  yes_field?: string | null

  // The chat the message is written in, by its id, on a board with several: each chat keeps its
  // own message and its own request (`draft_chat_load`). None for a board's one chat.
  chat?: string
}

// The parts of the browser's storage a draft uses: this device's, and the tab's own, where an
// earlier page kept its note.
export type DraftStores = {
  local: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> &
    Partial<Pick<Storage, 'length' | 'key'>>
  tab: Pick<Storage, 'getItem' | 'removeItem'>
}

// A failure whose words are written for the person sending. Anything else that is thrown, such
// as a lost connection, a timeout or an unreadable reply, is reported as a missing confirmation.
export class SendError extends Error {}

// What may be typed, and words handed back after a refusal put before it: see `use_composer`.
export const draft_length_max = 24576
export const draft_empty: Draft = { text: '', include_sketch: false, pending: null }
export const draft_key = (session: string) =>
  `tldraw-sync.chat.${session}${page_generation ? `.${page_generation}` : ''}`
const draft_key_legacy = (session: string) => `tldraw-sync.notify.${session}`

// The words, a selection with its preview, or a recording and the pictures of one message:
// in the draft or, once it is being sent, in the request, never both.
const draft_stored_length_max = crop_base64_max + pictures_base64_max + 256 * 1024

const request_timeout_ms = 5000

// A held question is answered within `chat_wait_ms`; the rest is for the answer to travel.
const chat_held_timeout_ms = chat_wait_ms + request_timeout_ms

// A picture is up to a megabyte, and the Mac may be reached over a relayed tailnet. Each
// picture after the first is given half as long again, up to the three more that fill the
// room all of a message's pictures share: further ones are smaller, not more to carry.
const picture_timeout_ms = 20_000
const pictures_timed_max = 3

// The pictures a draft or a request holds, in the order they were attached.
export function pictures_of(held: { crop?: CropDraft; crops?: CropDraft[] }): CropDraft[] {
  return held.crop ? [held.crop, ...(held.crops ?? [])] : []
}

// The same pictures as a draft and a request carry them: the first, then the rest.
export function pictures_fields(pictures: readonly CropDraft[]) {
  assert(pictures.length <= pictures_count_max, 'a message carries a few pictures')
  return { crop: pictures[0], crops: pictures.length > 1 ? pictures.slice(1) : undefined }
}

const pictures_length = (pictures: readonly CropDraft[]) =>
  pictures.reduce((total, picture) => total + picture.png.length, 0)

export const pictures_full = `A message carries up to ${pictures_count_max} pictures. Remove one.`

// One more picture on the message, or why it cannot go with the others.
export function pictures_added(held: readonly CropDraft[], next: CropDraft): CropDraft[] {
  if (held.length >= pictures_count_max) throw new SendError(pictures_full)

  if (pictures_length([...held, next]) > pictures_base64_max) {
    throw new SendError(
      'These pictures are too large to send together. Remove one, or send this one next.',
    )
  }

  return [...held, next]
}

// A picture a device holds is read for what it must be: its board, its edges, and the room it
// takes beside the rest of a message. Its bytes are opened where they are opened, not here:
// when the person picks one, where the view draws one, and by the board before it stores one.
// A draft is never dropped over a picture this device will not decode, or its words and the
// request waiting beside that picture would go with it.
function picture_held_valid(value: unknown, session: string): value is CropDraft {
  const c = value as CropDraft | null

  if (
    !c ||
    typeof c !== 'object' ||
    !crop_fields_known(c) ||
    typeof c.session !== 'string' ||
    c.session !== session ||
    !board_id_pattern.test(session) ||
    !crop_dimensions_valid(c.width, c.height) ||
    typeof c.png !== 'string' ||
    c.png.length > crop_base64_max
  )
    return false

  return true
}

function pictures_valid(pictures: readonly unknown[], session: unknown): boolean {
  return (
    pictures.length <= pictures_count_max &&
    pictures.every((picture) => picture_held_valid(picture, session as string)) &&
    pictures_length(pictures as CropDraft[]) <= pictures_base64_max
  )
}

// A chat is at most sixty-four requests, each with a note and an answer of 16 KiB.
const chat_size_bytes_max = 4 * 1024 * 1024

// This device's draft for a board. A note kept by an earlier page in the tab is moved here,
// once, with its unconfirmed request: that request carried the sketch, as every send then did.
// A draft that this page did not write is refused, never guessed at.
export function draft_load(session: string, stores: DraftStores): Draft {

  // The rows an earlier page kept under its bell held no words, and the chat replaces them.
  stores.tab.removeItem(`tldraw-sync.inbox.${session}`)
  const raw = stores.local.getItem(draft_key(session))

  if (raw !== null) return draft_parse(raw, false, session)

  if (page_generation) return draft_empty

  const legacy = stores.tab.getItem(draft_key_legacy(session))

  if (legacy === null) return draft_empty

  const draft = draft_parse(legacy, true, session)
  stores.local.setItem(draft_key(session), JSON.stringify(draft))
  stores.tab.removeItem(draft_key_legacy(session))
  return draft
}

export function draft_save(session: string, stores: DraftStores, draft: Draft): void {
  assert(draft.text.length <= draft_length_max, 'a draft is bounded')
  assert(draft.pending === null || send_valid(draft.pending), 'a pending request is replayable')
  draft_stored(stores, draft_key(session), JSON.stringify(draft))
}

function draft_stored(stores: DraftStores, key: string, json: string): void {
  try {
    stores.local.setItem(key, json)
  } catch (error) {
    if (!stores.local.key) throw error

    // Reclaiming what other drafts can give up takes one bounded attempt, and the write is
    // tried once more after it: a device that refused a write once may have room again.
    drafts_lighten(stores.local as Storage, key)
    stores.local.setItem(key, json)
  }
}

// On a board with several chats, each chat keeps its own message and its own request, under a
// key of its own, so a message that waits in one chat never holds up another. The board's own
// key is its one chat's while it has no more (`draft_load`).
const draft_chat_key = (session: string, chat: string) => `${draft_key(session)}.to.${chat}`

export function draft_chat_load(session: string, stores: DraftStores, chat: string): Draft {
  assert(member_label_valid(chat), 'a chat is named by its id')
  const raw = stores.local.getItem(draft_chat_key(session, chat))

  if (raw === null) return { ...draft_empty, chat }

  return { ...draft_parse(raw, false, session), chat }
}

// A chat with nothing written in it and nothing waiting keeps nothing.
export function draft_chat_save(session: string, stores: DraftStores, draft: Draft): void {
  const { chat } = draft
  assert(chat !== undefined && member_label_valid(chat), 'a message is kept for its chat')
  assert(draft.text.length <= draft_length_max, 'a draft is bounded')
  assert(draft.pending === null || send_valid(draft.pending), 'a pending request is replayable')
  const key = draft_chat_key(session, chat)

  if (!draft_written(draft) && draft.pending === null) return stores.local.removeItem(key)

  draft_stored(stores, key, JSON.stringify(draft))
}

// Whether a message has anything in it: words, shapes, pictures, a recording or a video.
export function draft_written(draft: Draft): boolean {
  const { text, selection, crop, voice, video } = draft
  return text !== '' || !!selection || !!crop || !!voice || !!video
}

export function draft_yes_kept(draft: Draft): Draft {
  const words = draft.yes_field
  if (words === null) return draft
  if (words === undefined || draft_yes_valid(draft.text, words)) return draft
  const { yes_field: _, ...rest } = draft
  return rest
}

export function words_subsequence(text: string, words: string): boolean {
  let at = 0
  for (let index = 0; index < text.length && at < words.length; index += 1) {
    if (text[index] === words[at]) at += 1
  }
  return at === words.length
}

function draft_yes_valid(text: string, words: unknown): words is string {
  return (
    typeof words === 'string' &&
    words !== '' &&
    request_text_valid(words) &&
    words_subsequence(text, words)
  )
}

// A video that has arrived, put in the message it was chosen for: in place of shapes, beside
// anything else. A message whose words are being sent from the field takes none.
export function draft_filmed(draft: Draft, video: VideoRef | undefined): Draft | null {
  if (draft.pending !== null && !draft.aside) return null

  return { ...draft, selection: undefined, preview: undefined, video }
}

const draft_prefix = 'tldraw-sync.chat.'
const boards_lightened_max = 256

// A device's storage is small, and a picture is most of a draft. When a save does not fit,
// the pictures waiting unsent in other drafts are let go, words and all else kept: the
// message being written now matters more than a picture parked elsewhere. A recording is
// never let go: it cannot be made again. Returns whether anything was freed. A request
// already made is never touched.
export function drafts_lighten(
  storage: Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem'>,
  keep_key: string,
): boolean {
  assert(keep_key.startsWith(draft_prefix), 'the draft being saved is a chat draft')
  const keys: string[] = []

  for (let index = 0; index < storage.length && keys.length < boards_lightened_max; index++) {
    const key = storage.key(index)

    if (key !== null && key.startsWith(draft_prefix) && key !== keep_key) keys.push(key)
  }

  let freed = false

  for (const key of keys) {
    try {
      const draft = JSON.parse(storage.getItem(key) ?? 'null') as Partial<Draft> | null

      // A request already made is never touched, nor the picture written beside it.
      if (draft === null || typeof draft !== 'object' || draft.pending != null) continue
      if (!draft.crop) continue

      const light = { ...draft, crop: undefined, crops: undefined }
      storage.setItem(key, JSON.stringify(light))
      freed = true
    } catch {
      // A draft that cannot be read or rewritten is left for its own board to refuse.
    }
  }

  return freed
}

// Pictures, a recording or a video go without a selection or the sketch, beside one another.
function draft_carried(draft: Partial<Draft>, session: string, accompanied: boolean): void {
  const { crop, crops, voice, video } = draft
  const more = crops === undefined || (crop !== undefined && Array.isArray(crops) && crops.length)

  if (!more || !pictures_valid(pictures_of(draft), session) || (crop && accompanied)) {
    throw Error('Cannot read this board’s cropped image.')
  }

  // A recording is held beside pictures, as it is sent with them: only shapes exclude it.
  if (voice !== undefined && (!voice_draft_valid(voice, session) || accompanied)) {
    throw Error('Cannot read this board’s recording.')
  }

  if (video !== undefined && (!video_ref_valid(video, session) || accompanied)) {
    throw Error('Cannot read this board’s video.')
  }
}

// A selection's preview, and the chat the message is written in.
function draft_marks(
  draft: Partial<Draft>,
  text: string,
): Pick<Draft, 'preview' | 'chat' | 'yes_field'> {
  const { preview, chat } = draft

  if (preview !== undefined && (!draft.selection || !preview_valid(preview))) {
    throw Error('Cannot read the selection preview.')
  }

  if (chat !== undefined && !member_label_valid(chat)) {
    throw Error('Cannot read this board’s draft.')
  }

  const yes_field =
    draft.yes_field === null
      ? null
      : draft_yes_valid(text, draft.yes_field)
        ? draft.yes_field
        : undefined
  return { preview, chat, yes_field }
}

function draft_parse(raw: string, legacy: boolean, session: string): Draft {
  if (raw.length > draft_stored_length_max) {
    throw Error('This board’s saved draft exceeds its size limit.')
  }

  const draft = JSON.parse(raw) as Partial<Draft> & { pending?: Partial<Send> | null }
  const text = draft.text

  if (typeof text !== 'string' || text.length > draft_length_max) {
    throw Error('Cannot read this board’s draft. Check the chat before sending.')
  }

  const include_sketch = legacy ? false : draft.include_sketch

  if (typeof include_sketch !== 'boolean') throw Error('Cannot read this board’s draft.')

  const selection = draft.selection

  if (
    selection !== undefined &&
    (!selection_valid(selection) || selection.session !== session || include_sketch)
  ) {
    throw Error('Cannot read this board’s attached selection.')
  }

  // Unsent old whole-board toggles do not authorize a new send. Exact pending retries survive.

  const { crop, crops, voice, video } = draft
  draft_carried(draft, session, selection !== undefined || include_sketch)

  const { preview, chat, yes_field } = draft_marks(draft, text)

  const fields = {
    text,
    include_sketch: false,
    ...(crop && { crop }),
    ...(crops && { crops }),
    ...(voice && { voice }),
    ...(voice && voice_strip_valid(draft.strip) && { strip: draft.strip }),
    ...(video && { video }),
    ...(preview && { preview }),
    ...(selection && { selection }),
    ...(chat !== undefined && { chat }),
    ...(yes_field !== undefined && { yes_field }),
  }
  const pending = draft.pending ?? null

  // A request for an interpretation, left unconfirmed by a page from before the upgrade, is
  // dropped here and never sent again. The words that were written stay.
  if (pending === null || event_kind_retired(pending.kind)) {
    return { ...fields, pending: null }
  }

  // Ignore any destination cached by older pages, preserving the request's replay key.
  const { target: _, ...fields_sent } = pending as Partial<Send> & { target?: unknown }
  const send = legacy ? { ...fields_sent, include_sketch: true } : fields_sent

  if (
    !send_valid(send) ||
    (send.crop && send.crop.session !== session) ||
    (send.voice && send.voice.session !== session) ||
    (send.video && send.video.session !== session) ||
    (send.selection && send.selection.session !== session)
  ) {
    throw Error('Cannot read this board’s unsent message. Check the chat before sending.')
  }

  return { ...fields, pending: send, ...(draft.aside === true && { aside: true as const }) }
}

export function send_valid(value: Partial<Send>): value is Send {
  const sketch = value.include_sketch
  const text = value.text
  const yes = value.yes_lines
  return (
    event_kinds.some((kind) => kind === value.kind) &&
    typeof value.request_id === 'string' &&
    request_id_pattern.test(value.request_id) &&
    typeof sketch === 'boolean' &&
    (text === undefined || (request_text_valid(text) && text.length > 0)) &&
    (yes === undefined ||
      yes === null ||
      (Number.isSafeInteger(yes.at) &&
        yes.at >= 0 &&
        typeof yes.text === 'string' &&
        yes.text !== '' &&
        request_text_valid(yes.text) &&
        typeof text === 'string' &&
        yes.at + yes.text.length <= text.length &&
        text.startsWith(yes.text, yes.at))) &&
    (value.page === undefined || request_page_valid(value.page)) &&
    (value.viewing_board === undefined || request_viewing_board_valid(value.viewing_board)) &&
    (value.viewing_page === undefined ||
      (value.viewing_board !== undefined && request_page_valid(value.viewing_page))) &&
    (value.selection === undefined || (!sketch && selection_valid(value.selection))) &&
    (value.crop === undefined || (!sketch && picture_held_valid(value.crop, value.crop.session))) &&
    (value.crops === undefined ||
      (!value.selection &&
        value.crop !== undefined &&
        Array.isArray(value.crops) &&
        value.crops.length > 0)) &&
    pictures_valid(pictures_of(value), value.crop?.session) &&
    (value.voice === undefined ||
      (!sketch && !value.selection && voice_draft_valid(value.voice, value.voice?.session))) &&
    (value.video === undefined || (!sketch && !value.selection && video_ref_valid(value.video))) &&
    (sketch
      ? typeof value.sketch_hash === 'string' && document_hash_pattern.test(value.sketch_hash)
      : value.sketch_hash === undefined &&
        (!!value.crop || !!value.voice || !!value.video || !!value.selection || !!text?.trim()))
  )
}

export function request_id(): string {

  // UUIDv7 is available on HTTP iPad origins via getRandomValues, unlike randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let time = Date.now()

  for (let i = 5; i >= 0; i--) {
    bytes[i] = time % 256
    time = Math.floor(time / 256)
  }

  bytes[6] = 0x70 | (bytes[6]! & 15)
  bytes[8] = 0x80 | (bytes[8]! & 63)
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return (
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-` +
    `${hex.slice(16, 20)}-${hex.slice(20)}`
  )
}

export function selection_capture(editor: Editor, session: string): Selection {
  return selection_of(editor, session, editor.getSelectedShapeIds())
}

// The reference a message carries to these shapes as they are drawn now.
export function selection_of(
  editor: Editor,
  session: string,
  selected: readonly string[],
): Selection {
  if (!selected.length || selected.length > selection_count_max) {
    throw new SendError(`Select between 1 and ${selection_count_max} shapes.`)
  }

  if (selected.some((id) => editor.isShapeHidden(id as TLShapeId))) {
    throw new SendError('Attach only shapes visible in this view.')
  }

  const ids = [...selected].sort()
  const records = selection_read(ids, (id) => editor.getShape(id as TLShapeId))

  if (records === 'selection_too_large') throw new SendError(selection_too_large)

  if (records === 'stale_selection') throw new SendError('Select the shapes again.')

  const selection = { session, ids, hash: document_hash(records) }

  if (!selection_valid(selection)) throw new SendError('This selection cannot be attached.')

  return selection
}

// Send and retry use the pinned reference, never the current editor selection.
export function send_prepare(
  text: string,
  selection?: Selection,
  crop?: CropDraft,
  voice?: VoiceDraft,
  crops?: CropDraft[],
  video?: VideoRef,
  page?: string,
  viewing?: { readonly board: string; readonly page?: string },
): Send {
  if (!request_text_valid(text)) {
    throw new SendError('Use up to 4000 characters without control marks.')
  }

  if (!selection && !crop && !voice && !video && text.trim() === '') {
    throw new SendError('Write a message, or attach a selection.')
  }

  const body: Send = {
    kind: event_kinds[0],
    request_id: request_id(),
    include_sketch: false,
    ...(selection && { selection }),
    ...(crop && { crop }),
    ...(crop && crops?.length && { crops }),
    ...(voice && { voice }),
    ...(video && { video }),
    ...(text ? { text } : {}),
    ...(page !== undefined && { page }),
    ...(viewing !== undefined && { viewing_board: viewing.board }),
    ...(viewing?.page !== undefined && { viewing_page: viewing.page }),
  }

  const light = { ...body, crop: undefined, crops: undefined, voice: undefined }
  const metadata = JSON.stringify(light)

  if (new TextEncoder().encode(metadata).length > request_size_bytes_max) {
    throw new SendError('The message is over 16 KiB. Shorten it.')
  }

  assert(send_valid(body), 'a prepared request is replayable')
  return body
}

// The board's link is all a page needs: no request carries a credential.
const fetch_options = (timeout_ms = request_timeout_ms) =>
  ({
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(timeout_ms),
  }) as const

export type Receipt = Pick<BoardEvent, 'id' | 'state' | 'created_at_ms' | 'sketch_hash'>
export type Outcome =
  { ok: true; receipt: Receipt } | { ok: false; message: string } | { ok: null; message: string }

export async function send_event(session: string, send: Send): Promise<Outcome> {
  const query = `?${board_query(session)}`
  const status = await fetch(path_status + query, fetch_options())

  if (!status.ok) throw new SendError('Cannot confirm the board version. Reconnect and retry.')

  const capability = await status.json()

  if (capability.protocol !== whiteboard_protocol || capability.session !== session) {
    return { ok: null, message: 'Update and restart the board. Your message is kept.' }
  }

  // Fence the POST as well: an older daemon replacing the one just checked must not strip text.
  // A board from before pages refuses a page, so it is not told one.
  const heavy = !!send.crop || !!send.voice
  const action = send.voice ? 'event/voice' : send.crop ? 'event/crop' : 'event/v2'
  const { yes_lines: _, ...wire } = send
  const sent =
    capability.pages === true
      ? wire
      : { ...wire, page: undefined, viewing_board: undefined, viewing_page: undefined }
  const post = async (pictures: readonly (CropDraft | CropNamed)[]) => {
    const [crop, ...rest] = pictures
    const crops = rest.length > 0 ? rest : undefined
    const response = await page_write(`${whiteboard_path}${action}${query}`, {
      ...fetch_options(heavy ? carried_timeout_ms(send) : request_timeout_ms),
      method: 'POST',
      body: JSON.stringify({ ...sent, crop, crops }),
      headers: { 'content-type': 'application/json' },
    })
    return { response, body: await response.json() }
  }
  let { response, body } = await post(await Promise.all(pictures_of(send).map(picture_named)))

  // The computer has let a GIF go since, or cannot get it: the message takes its picture along.
  if (response.status === 409 && body.code === 'gif_gone') {
    ({ response, body } = await post(pictures_of(send)))
  }

  if (!response.ok) {
    if (response.status < 500) return { ok: false, message: String(body.message) }

    throw new SendError('No durable confirmation. Send again to retry the same message.')
  }

  return { ok: true, receipt: receipt_checked(body, send) }
}

function carried_timeout_ms(send: Send): number {
  const more = send.crops?.length ?? 0
  assert(more < pictures_count_max, 'a message carries a few pictures')
  return picture_timeout_ms * (1 + Math.min(more, pictures_timed_max) / 2)
}

// The board names every picture it took, in order, at the size each was sent. The picture of a GIF
// from Giphy is the computer's own.
function pictures_confirmed(e: Partial<BoardEvent>, send: Send): boolean {
  const sent = pictures_of(send)
  const taken = e.crop ? [e.crop, ...(e.crops ?? [])] : []
  return (
    (e.crops === undefined) === (send.crops === undefined) &&
    taken.length === sent.length &&
    taken.every(
      (crop, index) =>
        crop_ref_valid(crop, sent[index]!.session) &&
        (sent[index]!.giphy !== undefined ||
          (crop.width === sent[index]!.width && crop.height === sent[index]!.height)),
    )
  )
}

function receipt_checked(value: unknown, send: Send): Receipt {
  const e = value as Partial<BoardEvent>
  const sketch = (e.include_sketch ?? true) === send.include_sketch

  if (
    e.request_id !== send.request_id ||
    e.kind !== send.kind ||
    e.text !== send.text ||
    !sketch ||
    !pictures_confirmed(e, send) ||
    (send.voice
      ? !voice_ref_valid(e.voice, send.voice.session) || e.voice.seconds !== send.voice.seconds
      : e.voice !== undefined) ||
    !video_same(e.video, send.video) ||
    (e.selection !== undefined && !selection_valid(e.selection)) ||
    !selection_equal(e.selection, send.selection) ||
    (send.include_sketch && e.sketch_hash !== send.sketch_hash) ||
    typeof e.id !== 'string' ||
    typeof e.sketch_hash !== 'string' ||
    !Number.isSafeInteger(e.created_at_ms) ||
    !event_states.some((state) => state === e.state)
  ) {
    throw new SendError('No exact confirmation. Update the board before retrying.')
  }

  return { id: e.id, state: e.state!, created_at_ms: e.created_at_ms!, sketch_hash: e.sketch_hash }
}

// The token this device was paired with, which lets it start, end and allow agents.
export const device_key = 'tldraw-sync.device'
const device_header = 'x-board-device'

export function device_token(): string | null {
  try {
    return window.localStorage.getItem(device_key)
  } catch {
    return null
  }
}

// One of the person's own actions on the board's agents. 'unpaired' when this device must be
// paired with the Mac first; false when the board refused for another reason.
async function agents_post(session: string, action: string, body: object) {
  const token = device_token()
  const response = await page_write(`${whiteboard_path}${action}?${board_query(session)}`, {
    ...fetch_options(),
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token && { [device_header]: token }) },
  })

  if (response.ok) {
    reply_unused(response)
    return true
  }

  const refusal = await response.json().catch(() => null)
  if (refusal?.code === 'unknown_model' || refusal?.code === 'unknown_effort') {
    return 'changed' as const
  }
  return refusal?.code === 'unpaired' ? ('unpaired' as const) : false
}

// An agent starts in a new chat, or carries on the chat named, by the id of the agent that began
// it; with the model chosen for it, or its own; for a workflow's panel, told which workflow.
export const agent_start = (
  session: string,
  agent: string,
  chat?: string,
  model?: string,
  effort?: Effort,
  about?: WorkflowAbout,
) =>
  agents_post(session, 'agent/start', {
    agent,
    ...(chat !== undefined && { chat }),
    ...(model !== undefined && { model }),
    ...(effort !== undefined && { effort }),
    ...(about !== undefined && { about }),
  })

// The level a working agent thinks at from the person's next message, by the agent's id.
export const agent_think = (session: string, member: string, effort: Effort) =>
  agents_post(session, 'agent/thinking', { member, effort })

// The models each agent set up on the Mac may work with, as its own program lists them, or
// null when the board does not say. The board may take some seconds to ask the programs.
export async function agent_models(session: string): Promise<Record<string, Thinkers> | null> {
  const token = device_token()
  const response = await fetch(`${whiteboard_path}agent/models?${board_query(session)}`, {
    ...fetch_options(),
    signal: AbortSignal.timeout(models_timeout_ms),
    headers: token ? { [device_header]: token } : {},
  }).catch(() => null)

  if (response === null || !response.ok) return null

  const answer = await response.json().catch(() => null)
  return thinkers_checked(answer?.thinkers, agent_names_max)
}

// Longer than the board waits for the programs.
const models_timeout_ms = 15_000

export const agent_end = (session: string, agent: string) =>
  agents_post(session, 'agent/end', { agent })

export const question_choose = (session: string, id: string, key: string, choice: number) =>
  agents_post(session, 'event/choose', { id, key, choice })

// Pairs this device with the Mac, with the code the Mac showed. True once it is paired.
// 'kept' when this page already held the token it is told: opened again, it says nothing.
export async function device_pair(code: string): Promise<'paired' | 'kept' | 'refused'> {
  const response = await fetch('/api/devices/pair', {
    ...fetch_options(),
    method: 'POST',
    body: JSON.stringify({ code }),
    headers: { 'content-type': 'application/json' },
  })
  const answer = response.ok ? await response.json().catch(() => null) : null

  if (typeof answer?.token !== 'string' || !/^[0-9a-f]{64}$/.test(answer.token)) return 'refused'

  const kept = window.localStorage.getItem(device_key) === answer.token
  window.localStorage.setItem(device_key, answer.token)
  return kept ? 'kept' : 'paired'
}

// The person stops a request not yet answered. The chat that follows shows it stopped; false
// when the board refused, because the request had ended meanwhile or the board was unlinked.
export async function event_stop(session: string, id: string): Promise<boolean> {
  assert(/^[0-9a-f-]{36}$/.test(id), 'a request is named by its id')
  const response = await page_write(`${whiteboard_path}event/stop?${board_query(session)}`, {
    ...fetch_options(),
    method: 'POST',
    body: JSON.stringify({ id }),
    headers: { 'content-type': 'application/json' },
  })
  reply_unused(response)
  return response.ok
}

// The person ticks an answer as checked, or takes the tick back, for every device. False when
// the board refused.
export async function event_check(session: string, id: string, checked: boolean) {
  assert(/^[0-9a-f-]{36}$/.test(id), 'a request is named by its id')
  const response = await page_write(`${whiteboard_path}event/check?${board_query(session)}`, {
    ...fetch_options(),
    method: 'POST',
    body: JSON.stringify({ id, checked }),
    headers: { 'content-type': 'application/json' },
  })
  reply_unused(response)
  return response.ok
}

// On Home the answer and its reply box need the same first chat. Share only
// the read in flight. Either view can leave without cancelling the other.
type FirstChat = {
  session: string
  stop: AbortController
  readers: number
  result: Promise<ChatResponse | Denied | null>
}
let first_chat: FirstChat | null = null

// The last cancellation ends sharing immediately, before fetch settles.
// A successor can take the slot while the old promise still has callbacks.
function first_phase(read: FirstChat) {
  if (first_chat !== read) return 'retired'
  return read.stop.signal.aborted ? 'aborted' : 'shared'
}

function first_read(session: string): FirstChat {
  if (first_chat?.session === session && first_phase(first_chat) === 'shared') return first_chat

  const stop = new AbortController()
  const result = chat_request(session, null, stop.signal).finally(() => {
    if (first_phase(read) !== 'retired') first_chat = null
  })
  const read = { session, stop, readers: 0, result }
  first_chat = read
  return read
}

// The board's chat. `since` is the change count last seen: an answer with no items means
// nothing changed. 'denied' means the board has no linked agent to chat with.
// With `since`, the board is asked to hold the question until the chat changes: an answer
// reaches the page as it is given, not at the next poll. `gone` ends a held question early.
export async function chat_fetch(
  session: string,
  since: number | null,
  gone?: AbortSignal,
  here?: string,
  roster?: string,
  away?: string,
): Promise<ChatResponse | Denied | null> {
  if (since !== null || !gone) return chat_request(session, since, gone, here, roster, away)
  gone.throwIfAborted()
  const read = first_read(session)
  read.readers++
  return new Promise((resolve, reject) => {
    const leave = () => {
      assert(read.readers > 0, 'each reader leaves at most once')
      if (--read.readers === 0) read.stop.abort()
      reject(gone.reason)
    }
    gone.addEventListener('abort', leave, { once: true })
    void read.result.then(resolve, reject).finally(() => gone.removeEventListener('abort', leave))
  })
}

async function chat_request(
  session: string,
  since: number | null,
  gone?: AbortSignal,
  here?: string,
  roster?: string,
  away?: string,
): Promise<ChatResponse | Denied | null> {
  const known = here === undefined ? '' : `&here=${here}`
  const members = roster === undefined ? '' : `&roster=${roster}`
  const asked = away === undefined ? '' : `&away=${away}`
  const after = since === null ? '' : `&since=${since}&wait=1${known}${members}${asked}`
  const limit_ms = since === null ? request_timeout_ms : chat_held_timeout_ms
  // A held question goes with the page's others, on its one held connection (held_fetch.ts).
  const ask = since === null ? board_poll : held_fetch
  const response = await ask(`${whiteboard_path}chat?${board_query(session)}${after}`, {
    ...fetch_options(),
    signal: gone ? signal_within(limit_ms, gone) : AbortSignal.timeout(limit_ms),
  })

  if (response.status === 403) {
    const refusal = await response.json().catch(() => null)
    const offer = offer_checked(refusal ?? {})
    return { denied: true, startable: offer?.startable ?? [], starting: offer?.starting ?? null }
  }

  if (!response.ok) return null

  const text = await response.text()

  if (text.length > chat_size_bytes_max) return null

  return chat_checked(JSON.parse(text), session)
}

// A board with no agent to chat with, and the agents the person could start there.
export type Denied = { denied: true; startable: readonly string[]; starting: string | null }

const agent_names_max = 8

function offer_checked(value: { startable?: unknown; starting?: unknown }) {
  const { startable, starting } = value

  if (
    (startable !== undefined &&
      (!Array.isArray(startable) ||
        startable.length > agent_names_max ||
        !startable.every(member_label_valid))) ||
    (starting !== undefined && !member_label_valid(starting))
  ) {
    return null
  }

  return {
    startable: (startable ?? []) as readonly string[],
    starting: (starting ?? null) as string | null,
  }
}

function chat_checked(value: unknown, session: string): ChatResponse | null {
  const chat = value as Partial<ChatResponse> & { protocol?: unknown }
  const count = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0
  const items = chat.items

  if (chat.protocol !== whiteboard_protocol || chat.session !== session) return null

  if (!count(chat.changes_count) || !count(chat.answers_count)) return null

  if (items !== null && (!Array.isArray(items) || items.length > events_count_max)) return null

  if (items !== null && !items!.every(chat_item_valid)) return null

  const messages = chat.messages

  if (
    messages !== undefined &&
    (items === null ||
      !Array.isArray(messages) ||
      messages.length > agent_messages_max ||
      !messages.every(agent_message_valid))
  )
    return null

  if (messages && new Set(messages.map((message) => message.answer_seq)).size !== messages.length) {
    return null
  }

  for (const asked of [chat.asked, chat.asked_away]) {
    if (
      asked !== undefined &&
      (items === null ||
        !Array.isArray(asked) ||
        asked.length > events_count_max ||
        !asked.every(asked_item_valid))
    )
      return null
  }

  if (chat.away !== undefined && !listening_key_pattern.test(String(chat.away))) return null

  if (!presence_valid(value)) return null

  const agents = chat.agents
  if (agents !== undefined && !agent_names_valid(agents)) return null
  if (agents && !value.listening.every((name) => agents.includes(name))) return null

  if (offer_checked(chat) === null) return null

  if (chat.crew !== undefined && !agent_names_valid(chat.crew)) return null

  // The crew as the board knows it: the same agents, in the same order, each whole.
  const members = chat.members ?? []
  const crew = chat.crew ?? []
  const known =
    Array.isArray(members) &&
    members.length === crew.length &&
    members.every((member, at) => member_valid(member) && member.label === crew[at])

  if (!known) return null

  return chat as ChatResponse
}
