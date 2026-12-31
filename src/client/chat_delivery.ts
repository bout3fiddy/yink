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
import { refusal_reload_clear } from './kept'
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
import { shape_is_guest } from '../shared/multiplayer'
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

export type Send = {
  kind: EventKind
  request_id: string
  include_sketch: boolean
  sketch_hash?: string
  crop?: CropDraft
  crops?: CropDraft[]
  voice?: VoiceDraft

  video?: VideoRef
  selection?: Selection
  text?: string

  page?: string

  viewing_board?: string
  viewing_page?: string

  yes_lines?: YesLines | null
}

export type Draft = {
  text: string
  include_sketch: boolean
  selection?: Selection
  preview?: string

  crop?: CropDraft
  crops?: CropDraft[]
  voice?: VoiceDraft

  strip?: VoiceStrip

  video?: VideoRef
  pending: Send | null

  aside?: true

  yes_field?: string | null

  chat?: string
}

export type DraftStores = {
  local: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> &
    Partial<Pick<Storage, 'length' | 'key'>>
  tab: Pick<Storage, 'getItem' | 'removeItem'>
}

export class SendError extends Error {}

export const draft_length_max = 24576
export const draft_empty: Draft = { text: '', include_sketch: false, pending: null }
export const draft_key = (session: string) =>
  `tldraw-sync.chat.${session}${page_generation ? `.${page_generation}` : ''}`
const draft_key_legacy = (session: string) => `tldraw-sync.notify.${session}`

const draft_stored_length_max = crop_base64_max + pictures_base64_max + 256 * 1024

const request_timeout_ms = 5000

const chat_held_timeout_ms = chat_wait_ms + request_timeout_ms

const picture_timeout_ms = 20_000
const pictures_timed_max = 3

export function pictures_of(held: { crop?: CropDraft; crops?: CropDraft[] }): CropDraft[] {
  return held.crop ? [held.crop, ...(held.crops ?? [])] : []
}

export function pictures_fields(pictures: readonly CropDraft[]) {
  assert(pictures.length <= pictures_count_max, 'a message carries a few pictures')
  return { crop: pictures[0], crops: pictures.length > 1 ? pictures.slice(1) : undefined }
}

const pictures_length = (pictures: readonly CropDraft[]) =>
  pictures.reduce((total, picture) => total + picture.png.length, 0)

export const pictures_full = `A message carries up to ${pictures_count_max} pictures. Remove one.`

export function pictures_added(held: readonly CropDraft[], next: CropDraft): CropDraft[] {
  if (held.length >= pictures_count_max) throw new SendError(pictures_full)

  if (pictures_length([...held, next]) > pictures_base64_max) {
    throw new SendError(
      'These pictures are too large to send together. Remove one, or send this one next.',
    )
  }

  return [...held, next]
}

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

const chat_size_bytes_max = 4 * 1024 * 1024

export function draft_load(session: string, stores: DraftStores): Draft {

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

    drafts_lighten(stores.local as Storage, key)
    stores.local.setItem(key, json)
  }
}

const draft_chat_key = (session: string, chat: string) => `${draft_key(session)}.to.${chat}`

export function draft_chat_load(session: string, stores: DraftStores, chat: string): Draft {
  assert(member_label_valid(chat), 'a chat is named by its id')
  const raw = stores.local.getItem(draft_chat_key(session, chat))

  if (raw === null) return { ...draft_empty, chat }

  return { ...draft_parse(raw, false, session), chat }
}

export function draft_chat_save(session: string, stores: DraftStores, draft: Draft): void {
  const { chat } = draft
  assert(chat !== undefined && member_label_valid(chat), 'a message is kept for its chat')
  assert(draft.text.length <= draft_length_max, 'a draft is bounded')
  assert(draft.pending === null || send_valid(draft.pending), 'a pending request is replayable')
  const key = draft_chat_key(session, chat)

  if (!draft_written(draft) && draft.pending === null) return stores.local.removeItem(key)

  draft_stored(stores, key, JSON.stringify(draft))
}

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

export function draft_filmed(draft: Draft, video: VideoRef | undefined): Draft | null {
  if (draft.pending !== null && !draft.aside) return null

  return { ...draft, selection: undefined, preview: undefined, video }
}

const draft_prefix = 'tldraw-sync.chat.'
const boards_lightened_max = 256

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

      if (draft === null || typeof draft !== 'object' || draft.pending != null) continue
      if (!draft.crop) continue

      const light = { ...draft, crop: undefined, crops: undefined }
      storage.setItem(key, JSON.stringify(light))
      freed = true
    } catch {
    }
  }

  return freed
}

function draft_carried(draft: Partial<Draft>, session: string, accompanied: boolean): void {
  const { crop, crops, voice, video } = draft
  const more = crops === undefined || (crop !== undefined && Array.isArray(crops) && crops.length)

  if (!more || !pictures_valid(pictures_of(draft), session) || (crop && accompanied)) {
    throw Error('Cannot read this board’s cropped image.')
  }

  if (voice !== undefined && (!voice_draft_valid(voice, session) || accompanied)) {
    throw Error('Cannot read this board’s recording.')
  }

  if (video !== undefined && (!video_ref_valid(video, session) || accompanied)) {
    throw Error('Cannot read this board’s video.')
  }
}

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

  if (pending === null || event_kind_retired(pending.kind)) {
    return { ...fields, pending: null }
  }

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

export function selection_of(
  editor: Editor,
  session: string,
  selected: readonly string[],
): Selection {
  const kept = [...selected].filter((id) => !shape_is_guest(editor.getShape(id as TLShapeId)))

  if (!kept.length || kept.length > selection_count_max) {
    throw new SendError(`Select between 1 and ${selection_count_max} shapes.`)
  }

  if (kept.some((id) => editor.isShapeHidden(id as TLShapeId))) {
    throw new SendError('Attach only shapes visible in this view.')
  }

  const ids = kept.sort()
  const records = selection_read(ids, (id) => editor.getShape(id as TLShapeId))

  if (records === 'selection_too_large') throw new SendError(selection_too_large)

  if (records === 'stale_selection') throw new SendError('Select the shapes again.')

  const selection = { session, ids, hash: document_hash(records) }

  if (!selection_valid(selection)) throw new SendError('This selection cannot be attached.')

  return selection
}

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

export const device_key = 'tldraw-sync.device'
const device_header = 'x-board-device'

export function device_token(): string | null {
  try {
    return window.localStorage.getItem(device_key)
  } catch {
    return null
  }
}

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

export const agent_think = (session: string, member: string, effort: Effort) =>
  agents_post(session, 'agent/thinking', { member, effort })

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

const models_timeout_ms = 15_000

export const agent_end = (session: string, agent: string) =>
  agents_post(session, 'agent/end', { agent })

export const question_choose = (session: string, id: string, key: string, choice: number) =>
  agents_post(session, 'event/choose', { id, key, choice })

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
  refusal_reload_clear()
  return kept ? 'kept' : 'paired'
}

export async function event_stop(
  session: string,
  id: string,
  along: readonly string[] = [],
): Promise<boolean> {
  assert(/^[0-9a-f-]{36}$/.test(id), 'a request is named by its id')
  const response = await page_write(`${whiteboard_path}event/stop?${board_query(session)}`, {
    ...fetch_options(),
    method: 'POST',
    body: JSON.stringify({ id, ...(along.length > 0 && { along }) }),
    headers: { 'content-type': 'application/json' },
  })
  reply_unused(response)
  return response.ok
}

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

type FirstChat = {
  session: string
  stop: AbortController
  readers: number
  result: Promise<ChatResponse | Denied | null>
}
let first_chat: FirstChat | null = null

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

  const members = chat.members ?? []
  const crew = chat.crew ?? []
  const known =
    Array.isArray(members) &&
    members.length === crew.length &&
    members.every((member, at) => member_valid(member) && member.label === crew[at])

  if (!known) return null

  return chat as ChatResponse
}
