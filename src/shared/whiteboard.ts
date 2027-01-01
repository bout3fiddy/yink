import type { BoardMember } from './board_member'
import { assert } from './assert'
import { board_id_pattern, board_name_clean, text_shows_words } from './board_session'

import { crop_ref_valid, crops_valid, pictures_count_max, type CropRef } from './chat_crop'
import { voice_ref_valid, type VoiceRef } from './chat_voice'
import { video_ref_valid, type VideoRef } from './chat_video'
import type { Selection } from './chat_selection'
import type { DocumentRecord } from './document_hash'
import { page_id_pattern } from './take'
import { page_name_clean } from './page_name'

export const whiteboard_protocol = 4

export const owner_pattern = /^[a-zA-Z0-9_-]{1,128}$/
export const credential_pattern = /^[0-9a-f]{64}$/

export const event_kinds = ['sketch_notify'] as const
export type EventKind = (typeof event_kinds)[number]

export const event_kinds_retired = ['interpret_request'] as const
export const event_kinds_stored = [...event_kinds, ...event_kinds_retired] as const
export type EventKindStored = (typeof event_kinds_stored)[number]

export const event_states = ['queued', 'received', 'working', 'updated', 'failed'] as const
export type EventState = (typeof event_states)[number]
export const event_state_terminal = (state: EventState) => state === 'updated' || state === 'failed'

export type Turn = {
  readonly id: string
  readonly part: 'active' | 'carried' | 'answer' | 'stopped'
}

export const turn_valid = (value: unknown): value is Turn => {
  const turn = value as Partial<Turn> | null
  return !!turn && typeof turn === 'object' && Object.keys(turn).length === 2 &&
    typeof turn.id === 'string' && /^[a-f0-9-]{36}$/.test(turn.id) &&
    (turn.part === 'active' || turn.part === 'carried' ||
      turn.part === 'answer' || turn.part === 'stopped')
}

export const turn_fits = (turn: Turn, state: EventState) => {
  if (!turn_valid(turn)) return false
  if (turn.part === 'active') return state === 'working'
  if (turn.part === 'carried') return state === 'updated'
  if (turn.part === 'stopped') return state === 'failed'
  return event_state_terminal(state)
}

export type BoardEvent = {
  claim?: BoardMember
  turn?: Turn
  id: string
  kind: EventKindStored
  sketch_hash: string
  created_at_ms: number
  state: EventState

  unpolled?: true
  interrupted?: true

  stopped?: true

  question?: Question
  message?: string

  draft?: string

  heard?: string
  takes_heard?: string
  heard_recording?: true

  steps?: readonly WorkStep[]

  said?: readonly WorkStep[]
  text?: string
  request_id?: string

  agent_sent?: true

  guest_name?: string

  workflow?: WorkflowMark

  approval?: {
    readonly draft: string
    readonly digest: string
    readonly target?: BoardMember
  }

  page?: string

  page_name?: string

  viewing_board?: string
  viewing_board_name?: string
  viewing_page?: string
  viewing_page_name?: string
  include_sketch?: boolean
  crop?: CropRef

  crops?: CropRef[]
  voice?: VoiceRef

  video?: VideoRef
  selection?: Selection
  selected_shapes?: DocumentRecord[]
  shapes_count?: number
  revision_sent?: number
  revision_answered?: number

  canvas_page?: string
  prior_answers?: number
  answer_seq?: number
  answered_at_ms?: number

  title?: string

  checked_at_ms?: number

  asked?: Asked

  held_for?: BoardMember
}

export type WorkflowMark = { readonly id: string; readonly name: string }

export const workflow_mark_valid = (value: unknown): value is WorkflowMark => {
  const mark = value as Partial<WorkflowMark> | null
  return (
    !!mark &&
    typeof mark === 'object' &&
    Object.keys(mark).length === 2 &&
    typeof mark.id === 'string' &&
    /^[0-9a-f]{16}$/.test(mark.id) &&
    typeof mark.name === 'string' &&
    text_shows_words(mark.name) &&
    [...mark.name].length <= 60 &&
    request_text_valid(mark.name)
  )
}

export type Asked = {
  readonly by: BoardMember
  readonly to: BoardMember
  readonly hops: number
  readonly board?: string
}

export const asked_hops_max = 3

export const request_size_bytes_max = 16 * 1024
export const question_text_max = 80
export const question_detail_max = 12_000
export const question_bytes_max = request_size_bytes_max + 4 * question_detail_max
export const request_id_pattern = /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/
export const text_code_points_max = 4000
const text_controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]/u

export const request_text_clean = (value: string) => {
  const cleaned = value.replace(new RegExp(unshown, 'gu'), '')
  assert(cleaned.length <= value.length, 'cleaning only removes hidden marks')
  assert(!unshown.test(cleaned), 'no hidden mark survives cleaning')
  return cleaned
}

export const request_text_valid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 2 * text_code_points_max &&
  [...value].length <= text_code_points_max &&
  !text_controls.test(value) &&
  !unshown.test(value)

const unshown =
  /[\p{Bidi_Control}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff\u{e0000}-\u{e007f}]/u

const unseen =
  /[\p{Default_Ignorable_Code_Point}\r\u2028\u2029\u2800\ufff9-\ufffb]/u
const emoji_sign = '\\p{Extended_Pictographic}'
const emoji_join = `(?<=${emoji_sign})\\ufe0f|` +
  `(?<=${emoji_sign}[\\ufe0f\\p{Emoji_Modifier}]?)\\u200d(?=${emoji_sign})`
const to_spell = new RegExp(
  `(?!${emoji_join})(?:${unshown.source}|${unseen.source})`, 'gu')

export function hidden_spelled(value: string): string {
  const spelled = value.replace(to_spell, (sign) =>
    `\\u{${sign.codePointAt(0)!.toString(16)}}`)
  assert(!unshown.test(spelled), 'what a person approves hides nothing')
  return spelled
}

export const reply_size_bytes_max = 16 * 1024
export const reply_text_valid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= reply_size_bytes_max &&
  !text_controls.test(value) &&
  !unshown.test(value) &&
  value.trim().length > 0 &&
  new TextEncoder().encode(value).length <= reply_size_bytes_max

export type EventRequest = Pick<
  BoardEvent,
  | 'request_id'
  | 'text'
  | 'agent_sent'
  | 'guest_name'
  | 'workflow'
  | 'held_for'
  | 'page'
  | 'page_name'
  | 'viewing_board'
  | 'viewing_board_name'
  | 'viewing_page'
  | 'viewing_page_name'
  | 'include_sketch'
  | 'selection'
  | 'crop'
  | 'crops'
  | 'voice'
  | 'video'
>


export const events_count_max = 64

export const message_length_max = 280

export type Question = {
  key: string
  text: string
  detail?: string
  shell?: true
  folder?: string
  choices: string[]
  chosen?: number

  after?: number
}

export const question_choices_max = 4
export const recovery_question = {
  text: "can't tell whether this finished. Run it again?",
  choices: ['Leave it', 'Run again'],
}

const words_short = (value: unknown, max: number) =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  [...value].length <= max &&
  !text_controls.test(value) &&
  !unshown.test(value)

const choice_valid = (chosen: unknown, count: number) =>
  Number.isSafeInteger(chosen) && (chosen as number) >= 0 && (chosen as number) < count

export function question_valid(value: unknown): value is Question {
  assert(question_choices_max >= 2, 'a question offers a choice')
  const q = value as Record<string, unknown> | null

  if (!q || typeof q !== 'object' || Array.isArray(q)) return false

  const known = ['key', 'text', 'detail', 'shell', 'folder', 'choices', 'chosen', 'after']
  const choices = q.choices
  return (
    Object.keys(q).every((key) => known.includes(key)) &&
    typeof q.key === 'string' &&
    /^[0-9a-f-]{36}$/.test(q.key) &&
    words_short(q.text, question_text_max) &&
    (q.detail === undefined || words_short(q.detail, question_detail_max)) &&
    (q.shell === undefined || (q.shell === true && q.detail !== undefined)) &&
    (q.folder === undefined || words_short(q.folder, 80)) &&
    Array.isArray(choices) &&
    choices.length >= 2 &&
    choices.length <= question_choices_max &&
    choices.every((choice) => words_short(choice, 24)) &&
    new Set(choices).size === choices.length &&
    (q.chosen === undefined || choice_valid(q.chosen, choices.length)) &&
    (q.after === undefined || (Number.isSafeInteger(q.after) && (q.after as number) >= 0))
  )
}

export const stopped_message = 'Stopped.'

export const carried_message = 'Carried on with your next message; the answer is under it.'

export const retired_message = 'Interpret was retired. Send again and say what you want.'

export const whiteboard_path = '/api/whiteboard/'
export type Binding = { session: string; owner: string; token: string; generation?: string }

export const header_board_stage = 'x-board-stage'

export type WorkStep = { readonly at_ms: number; readonly text: string }

export const work_steps_max = 50

export function work_steps_valid(value: unknown): value is readonly WorkStep[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > work_steps_max) return false

  return value.every(
    (step: Partial<WorkStep> | null, index) =>
      step !== null &&
      typeof step === 'object' &&
      Object.keys(step).length === 2 &&
      Number.isSafeInteger(step.at_ms) &&
      step.at_ms! >= (index === 0 ? 0 : (value[index - 1] as WorkStep).at_ms) &&
      typeof step.text === 'string' &&
      !unshown.test(step.text) &&
      step.text.length > 0 &&
      step.text.length <= message_length_max,
  )
}

export function work_steps_added(
  steps: readonly WorkStep[] | undefined,
  text: string,
  now_ms: number,
): readonly WorkStep[] {
  assert(text.length > 0 && text.length <= message_length_max, 'a step is a status line')
  const last_ms = steps?.at(-1)?.at_ms ?? 0
  const next = [...(steps ?? []), { at_ms: Math.max(now_ms, last_ms), text }]
  const kept = next.slice(-work_steps_max)
  assert(work_steps_valid(kept), 'kept steps are in order and bounded')
  assert(kept.at(-1)!.text === text, 'the newest step is kept')
  return kept
}

export const work_said_max = 12

export function work_said_valid(value: unknown): value is readonly WorkStep[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > work_said_max) return false

  return value.every(
    (said: Partial<WorkStep> | null, index) =>
      said !== null &&
      typeof said === 'object' &&
      Object.keys(said).length === 2 &&
      Number.isSafeInteger(said.at_ms) &&
      said.at_ms! >= (index === 0 ? 0 : (value[index - 1] as WorkStep).at_ms) &&
      typeof said.text === 'string' &&
      said.text !== '' &&
      reply_text_valid(said.text),
  )
}

export function work_said_added(
  said: readonly WorkStep[] | undefined,
  text: string,
  now_ms: number,
): readonly WorkStep[] {
  assert(text !== '' && reply_text_valid(text), 'what is said is the text of an answer')
  const prior = said ?? []

  if (prior.length >= work_said_max) return prior

  const next = [...prior, { at_ms: Math.max(now_ms, prior.at(-1)?.at_ms ?? 0), text }]
  assert(work_said_valid(next), 'what is said is kept in order and bounded')
  return next
}

export function answer_after_said(
  said: readonly WorkStep[],
  answer: string,
): { said: readonly WorkStep[]; answer: string } {
  assert(said.length > 0 && answer !== '', 'an answer follows things said')
  let rest = answer.trimStart()

  for (const each of said) {
    const text = each.text.trim()

    if (!rest.startsWith(text)) return { said, answer }

    rest = rest.slice(text.length).trimStart()
    assert(rest.length < answer.length, 'each thing said takes words from the answer')
  }

  if (rest !== '') return { said, answer: rest }

  const last = said.at(-1)
  assert(last !== undefined, 'an answer after nothing said is the answer')
  return { said: said.slice(0, -1), answer: last.text }
}

export function event_message_valid(state: EventState, message: unknown): boolean {
  if (message === undefined) return true

  if (event_state_terminal(state)) return reply_text_valid(message)

  return typeof message === 'string' && message.length <= message_length_max &&
    !text_controls.test(message) && !unshown.test(message)
}

export const delivery_text = (event: BoardEvent) =>
  event.selection && !event.text?.trim()
    ? 'Selected shapes attached. If unavailable, ask for an updated host. Do not fetch the board.'
    : event.text

export const request_page_valid = (page: unknown): page is string =>
  typeof page === 'string' && page_id_pattern.test(page)

export const request_viewing_board_valid = (board: unknown): board is string =>
  typeof board === 'string' && board_id_pattern.test(board)

const request_page_name_valid = (name: unknown): name is string =>
  typeof name === 'string' && page_name_clean(name) === name

const request_viewing_board_name_valid = (name: unknown): name is string =>
  typeof name === 'string' && board_name_clean(name, 120) === name

export function event_request_complete(request: EventRequest): boolean {
  if (request.page !== undefined && !request_page_valid(request.page)) return false

  if (request.page_name !== undefined) {
    if (request.page === undefined || !request_page_name_valid(request.page_name)) return false
  }

  if (request.viewing_board !== undefined && !request_viewing_board_valid(request.viewing_board)) {
    return false
  }

  if (request.viewing_board_name !== undefined) {
    if (
      request.viewing_board === undefined ||
      !request_viewing_board_name_valid(request.viewing_board_name)
    ) {
      return false
    }
  }

  if (request.viewing_page !== undefined) {
    if (request.viewing_board === undefined || !request_page_valid(request.viewing_page)) {
      return false
    }
  }

  if (request.viewing_page_name !== undefined) {
    if (request.viewing_page === undefined || !request_page_name_valid(request.viewing_page_name)) {
      return false
    }
    assert(request.viewing_board !== undefined, 'a viewed page is named only with its board')
  }

  const alone = !request.selection && request.include_sketch === false
  const { crop, crops, video } = request
  const filmed = video === undefined || video_ref_valid(video)
  const pictured =
    crop === undefined
      ? crops === undefined
      : crop_ref_valid(crop) && (crops === undefined || crops_valid(crops, crop))

  if (request.voice !== undefined) {
    return voice_ref_valid(request.voice) && pictured && filmed && alone
  }

  if (crop !== undefined || crops !== undefined) {
    if (request.selection !== undefined) {
      return (
        request.include_sketch === false &&
        crops === undefined &&
        video === undefined &&
        pictured
      )
    }

    return pictured && filmed && alone
  }

  if (video !== undefined) return filmed && alone

  if (request.selection !== undefined) return request.include_sketch === false

  if (request.include_sketch !== false) return true

  assert(alone, 'words left alone go without a sketch or a selection')
  return typeof request.text === 'string' && request.text.trim().length > 0
}

export const event_carried_here = (event: Partial<EventRequest>, session: string) =>
  [event.crop, event.voice, event.video].every((carried) => !carried || carried.session === session)

export function event_pictures(event: Pick<BoardEvent, 'crop' | 'crops'>): CropRef[] {
  assert(event.crop !== undefined || event.crops === undefined, 'more pictures follow a first')
  const pictures = event.crop ? [event.crop, ...(event.crops ?? [])] : []
  assert(pictures.length <= pictures_count_max, 'a message carries a few pictures')
  return pictures
}

export function event_kind_retired(kind: unknown): boolean {
  const retired = event_kinds_retired.some((candidate) => candidate === kind)
  assert(!retired || !event_kinds.some((candidate) => candidate === kind), 'a kind is one or other')
  return retired
}

assert(Number.isInteger(whiteboard_protocol) && whiteboard_protocol > 0, 'a protocol is counted')
assert(retired_message.length <= message_length_max, 'the retirement notice fits a row')
assert(reply_text_valid(retired_message), 'the retirement notice is a valid answer')
assert(reply_text_valid(stopped_message), 'what a stopped request says is a valid answer')
assert(reply_text_valid(carried_message), 'what a carried request says is a valid answer')
assert(words_short(recovery_question.text, 80), 'the recovery question may be asked')
assert(
  recovery_question.choices.every((choice) => words_short(choice, 24)),
  'each choice of the recovery question may be shown',
)
assert(text_code_points_max * 4 <= reply_size_bytes_max, 'any valid answer fits in its bytes')
