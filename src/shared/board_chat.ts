// Anyone with the board link can read the shared conversation. Describe attachments in public
// chat without including their pixels or selected records. The winning consumer gets those
// through its binding. Public status contains no conversation text.

import { voice_peaks_valid } from './chat_voice'
import { video_seconds_valid } from './chat_video'
import { pictures_count_max } from './chat_crop'
import {
  member_chat,
  member_label_valid,
  member_valid,
  type BoardMember,
  type ChatsRead,
} from './board_member'
import { selection_count_max } from './chat_selection'
import { assert } from './assert'
import type { ThinkingShown } from './agent_models'
import type { AgentGauges } from './agent_gauges'
import { takes_named } from './take'
import { board_name_length_max, document_hash_pattern } from './constants'
import { person_name_clean } from './multiplayer'
import {
  event_kinds_stored,
  question_valid,
  type Question,
  event_state_terminal,
  event_states,
  message_length_max,
  reply_text_valid,
  request_id_pattern,
  request_page_valid,
  request_text_valid,
  work_steps_valid,
  work_said_valid,
  type WorkStep,
  type BoardEvent,
  type EventKindStored,
  type EventState,
  workflow_mark_valid,
  type WorkflowMark,
} from './whiteboard'

// Standalone messages share the durable answer sequence, not the request queue. The replay key
// stays in the journal; a visitor needs only the words, their order and the board's timestamp.
export type AgentMessage = {
  author?: BoardMember
  text: string
  answer_seq: number
  created_at_ms: number
}
export const agent_messages_max = 64

export const agent_message_valid = (value: unknown): value is AgentMessage => {
  const message = value as Partial<AgentMessage> | null
  return (
    !!message &&
    (message.author === undefined || member_valid(message.author)) &&
    reply_text_valid(message.text) &&
    count_valid(1)(message.answer_seq) &&
    count_valid(0)(message.created_at_ms)
  )
}

export type ChatItem = {
  readonly claim?: BoardMember
  readonly prior_answers?: number
  readonly id: string
  readonly request_id: string | null
  readonly kind: EventKindStored
  readonly include_sketch: boolean
  readonly cropped?: true

  // How many pictures went with the request, when more than one.
  readonly pictures_count?: number

  // A recording went with the request: its length in seconds.
  readonly voiced?: number
  readonly voiced_peaks?: readonly number[]

  // A video went with the request, and its length in seconds when the sending page could read
  // it. Its bytes are only ever the agent's.
  readonly filmed?: true
  readonly filmed_seconds?: number
  readonly selected_count?: number
  readonly text: string | null

  readonly agent_sent?: true

  readonly guest_name?: string

  // The workflow whose run it is: the chat names the workflow as who asked, not the person.
  readonly workflow?: WorkflowMark

  // The sketch that went with the words, as it was: its hash and how many shapes it held.
  readonly sketch_hash: string | null
  readonly shapes_count: number | null
  readonly created_at_ms: number
  readonly state: EventState

  // The person stopped it: it ended as asked, not in trouble.
  readonly stopped?: true

  // The person ticked its answer checked, on any device: it is read on every one.
  readonly checked?: true

  // What the agent asks the person before it goes on, while the request is open.
  readonly question?: Question

  // A status line while the agent works; the agent's answer once the request has ended.
  readonly status: string | null
  readonly reply: string | null

  // The answer as far as the agent has written it, while it is still writing.
  readonly draft?: string

  // What the agent said it was doing, step by step, with when.
  readonly steps?: readonly WorkStep[]

  // What the agent told the person while it worked, before its answer, with when.
  readonly said?: readonly WorkStep[]

  // What the person said in their recording or takes, as it was heard.
  readonly heard?: string
  readonly takes_heard?: string

  // The place of the answer in the board's count of answers, and the Agent canvas revision
  // the answer was given at, when the canvas moved while the request was open.
  readonly answer_seq: number | null
  readonly answered_at_ms: number | null
  readonly canvas_revision: number | null
  readonly canvas_page?: string

  // The page the person was on when they sent it, where its agent was set to work.
  readonly page?: string
}

// A request one agent asked another, as the asker's conversation shows it: who asked whom,
// the words asked, and the answer once it came. It is never the person's: no receipt, no news.
export type AskedItem = {
  readonly id: string
  readonly by: string
  readonly to: string
  readonly text: string
  readonly state: EventState
  readonly reply: string | null
  readonly created_at_ms: number
  readonly answered_at_ms: number | null
  readonly prior_answers: number

  // What the agent asked the person before it goes on, while the request is open.
  readonly question?: Question

  // Asked by an agent of another board: that board's name. The question is
  // then shown in the conversation of the agent asked.
  readonly from?: string

  // Asked of an agent of another board: that board's name. It waits there, and is shown here in
  // the asker's conversation too.
  readonly at?: string

  // The chats of the asker, when it is of this board, and of the agent asked, each by the id of
  // the agent that began it.
  readonly by_chat?: string
  readonly to_chat?: string
}

// A sleeping agent is still listening. Sleep is live state, never part of a saved answer.
export type AgentPresence = {
  readonly listening: readonly string[]
  readonly sleeping?: readonly string[]
}

export type ChatResponse = AgentPresence & {
  readonly session: string
  readonly changes_count: number
  readonly answers_count: number
  readonly messages?: readonly AgentMessage[]
  readonly items: readonly ChatItem[] | null

  // What the agents asked one another, beside the person's requests, never among them.
  readonly asked?: readonly AskedItem[]

  // What agents of this board asked on other boards, and a key of it that a reader sends back:
  // apart from `asked`, since a page of an older Yink does not know them.
  readonly asked_away?: readonly AskedItem[]
  readonly away?: string

  // The agents' names, when a board has more than one to choose between.
  readonly agents?: readonly string[]

  // The agents the person can start on this board, set up on the Mac, and the one starting.
  readonly startable?: readonly string[]
  readonly starting?: string

  // The agent the person last started here, by its name, once the board knows which it is.
  readonly started?: string

  // Every agent of the board by name, even one alone: the ones the person can end.
  readonly crew?: readonly string[]

  // The agents of the crew as the board knows them, in its order: each with its id, and the chat
  // it carries on, by the id of the agent that began it, when it carries on one.
  readonly members?: readonly BoardMember[]

  // How hard each working agent thinks, by its id, where its level can be changed.
  readonly thinking?: Readonly<Record<string, ThinkingShown>>
  readonly gauges?: Readonly<Record<string, AgentGauges>>
}

// A short key for listening names or member ids, which a reader sends back with a question
// it asks to be held. A board where others listen now answers at once instead, so a coming or
// going between two questions is shown then, not when the wait runs out. FNV-1a, 32 bits: two
// lists that share a key only leave a reader as late as a plain wait would.
export const listening_key_pattern = /^[0-9a-f]{8}$/

export function listening_key(names: readonly string[], sleeping: readonly string[] = []): string {
  assert(sleeping.every((name) => names.includes(name)), 'sleeping agents still listen')
  assert(names.every((name) => !name.includes('\n')), 'no name holds the break that joins them')
  let hash = 0x811c9dc5

  // An empty name separates the lists. With none asleep keep the old key.
  const both = sleeping.length === 0 ? names : [...names, '', ...sleeping]
  for (const char of both.join('\n')) {
    hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0
  }

  const key = hash.toString(16).padStart(8, '0')
  assert(listening_key_pattern.test(key), 'a key is eight hex digits')
  return key
}

const count_max = 2 ** 48

// What a paired reader is shown of one durable request. Nothing of the host's replay or
// delivery bookkeeping is added, and nothing is invented: a missing field stays missing.
export function chat_item(
  event: BoardEvent,
  read: ChatsRead = (member) => member,
  page: string | null | undefined = event.canvas_page ?? event.page,
): ChatItem {
  const terminal = event_state_terminal(event.state)
  const sketch = event.include_sketch !== false
  const sent = event.revision_sent
  const answered = event.revision_answered
  // A null page says that others drew while this was asked, and its agent did not.
  const moved = page !== null && sent !== undefined && answered !== undefined && answered > sent
  const item: ChatItem = {
    id: event.id,
    ...(event.claim && { claim: read(event.claim) }),
    ...(event.prior_answers !== undefined && { prior_answers: event.prior_answers }),
    request_id: event.request_id ?? null,
    kind: event.kind,
    include_sketch: sketch,
    ...(event.crop && { cropped: true }),
    ...(event.crops && { pictures_count: 1 + event.crops.length }),
    ...(event.voice && { voiced: event.voice.seconds }),
    ...(event.voice?.peaks && { voiced_peaks: event.voice.peaks }),
    ...(event.video && { filmed: true }),
    ...(event.video?.seconds !== undefined && { filmed_seconds: event.video.seconds }),
    ...(event.selection && { selected_count: event.selection.ids.length }),
    text: event.text ?? null,
    ...(event.workflow && { workflow: event.workflow }),
    ...(event.agent_sent && { agent_sent: true }),
    ...(event.guest_name !== undefined && { guest_name: event.guest_name }),
    sketch_hash: sketch ? event.sketch_hash : null,
    shapes_count: sketch ? (event.shapes_count ?? null) : null,
    created_at_ms: event.created_at_ms,
    state: event.state,
    ...(event.stopped && { stopped: true }),
    ...(event.checked_at_ms !== undefined && { checked: true }),
    ...(!terminal && event.question && { question: event.question }),
    status: event.interrupted
      ? 'Interrupted by handoff'
      : terminal
        ? null
        : (event.message ?? null),
    reply: terminal ? (event.message ?? null) : null,
    ...(!terminal && event.draft !== undefined && { draft: event.draft }),
    ...(event.heard !== undefined && { heard: event.heard }),
    ...(event.takes_heard !== undefined && { takes_heard: event.takes_heard }),
    ...(event.steps !== undefined && { steps: event.steps }),
    ...(event.said !== undefined && { said: event.said }),
    answer_seq: event.answer_seq ?? null,
    answered_at_ms: event.answered_at_ms ?? null,
    canvas_revision: moved ? answered : null,
    ...(moved && page !== undefined && { canvas_page: page }),
    ...(event.page !== undefined && request_page_valid(event.page) && { page: event.page }),
  }
  assert(item.include_sketch || item.sketch_hash === null, 'words alone name no sketch')
  assert(chat_item_valid(item), 'the board serves only what a reader accepts')
  return item
}

// `from` is the name of the asker's board, when that is another board.
export function asked_item(
  event: BoardEvent,
  from?: string,
  read: ChatsRead = (member) => member,
): AskedItem {
  assert(event.asked !== undefined && event.text !== undefined, 'only an agent asks in words')
  assert((from !== undefined) === (event.asked.board !== undefined), 'from another board, named')
  const terminal = event_state_terminal(event.state)
  const item: AskedItem = {
    id: event.id,
    by: event.asked.by.label,
    to: event.asked.to.label,
    text: event.text,
    state: event.state,
    reply: terminal ? (event.message ?? null) : null,
    created_at_ms: event.created_at_ms,
    answered_at_ms: event.answered_at_ms ?? null,
    prior_answers: event.prior_answers ?? 0,
    ...(!terminal && event.question && { question: event.question }),
    ...(from !== undefined && { from }),
    ...(from === undefined && { by_chat: member_chat(read(event.asked.by)) }),
    to_chat: member_chat(read(event.asked.to)),
  }
  assert(asked_item_valid(item), 'the board serves only what a reader accepts')
  assert(item.reply === null || terminal, 'an answer is shown only once it is given')
  assert((item.from === undefined) === (item.by_chat !== undefined), 'a chat is of this board')
  return item
}

// The same question on the asker's own board, where `at` names the board asked and
// `prior_answers` is counted among this board's answers. What the agent asked there puts to the
// person is answered there.
export function asked_away_item(
  event: BoardEvent,
  at: string,
  prior_answers: number,
  read: ChatsRead,
): AskedItem {
  assert(event.asked?.board !== undefined && event.text !== undefined, 'asked on another board')
  const terminal = event_state_terminal(event.state)
  const item: AskedItem = {
    id: event.id,
    by: event.asked.by.label,
    to: event.asked.to.label,
    text: event.text,
    state: event.state,
    reply: terminal ? (event.message ?? null) : null,
    created_at_ms: event.created_at_ms,
    answered_at_ms: event.answered_at_ms ?? null,
    prior_answers,
    at,
    by_chat: member_chat(read(event.asked.by)),
  }
  assert(asked_item_valid(item), 'the board serves only what a reader accepts')
  return item
}

// Read by the page from the network: every field is checked before it is shown.
export function asked_item_valid(value: unknown): value is AskedItem {
  const item = value as Record<string, unknown> | null

  if (!item || typeof item !== 'object') return false

  const reply = item.reply
  const { from, at } = item
  const board_name = (name: unknown) =>
    typeof name === 'string' && name.length > 0 && name.length <= board_name_length_max
  return (
    typeof item.id === 'string' &&
    /^[0-9a-f-]{36}$/.test(item.id) &&
    member_label_valid(item.by) &&
    member_label_valid(item.to) &&
    (from === undefined || (at === undefined && board_name(from))) &&
    (at === undefined || (item.to_chat === undefined && board_name(at))) &&
    (from !== undefined || at !== undefined || item.by !== item.to) &&
    (item.by_chat === undefined || (from === undefined && member_label_valid(item.by_chat))) &&
    (item.to_chat === undefined || member_label_valid(item.to_chat)) &&
    request_text_valid(item.text) &&
    item.text !== '' &&
    event_states.includes(item.state as EventState) &&
    (reply === null ||
      (event_state_terminal(item.state as EventState) &&
        typeof reply === 'string' &&
        (reply.length <= message_length_max || reply_text_valid(reply)))) &&
    count_valid(0)(item.created_at_ms) &&
    nullable(item.answered_at_ms, count_valid(0)) &&
    count_valid(0)(item.prior_answers) &&
    (item.question === undefined ||
      (!event_state_terminal(item.state as EventState) && question_valid(item.question)))
  )
}

const nullable = <T>(value: unknown, check: (value: unknown) => value is T): value is T | null =>
  value === null || check(value)
const string_valid = (value: unknown): value is string => typeof value === 'string'
const count_valid =
  (minimum: number) =>
  (value: unknown): value is number =>
    Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) < count_max

const status_valid = (status: unknown): status is string | null =>
  status === null ||
  (typeof status === 'string' && status.length <= message_length_max && request_text_valid(status))

const takes_heard_valid = (item: Record<string, unknown>): boolean => {
  const words = item.takes_heard
  return words === undefined ||
    (takes_named(item.text as string | null).length > 0 &&
      request_text_valid(words) &&
      words !== '')
}

// Read by the page from the network: every field is checked before it is shown.
export function chat_item_valid(value: unknown): value is ChatItem {
  const item = value as Record<string, unknown> | null

  if (!item || typeof item !== 'object') return false

  const status = item.status
  const reply = item.reply
  return (
    (item.claim === undefined || member_valid(item.claim)) &&
    typeof item.id === 'string' &&
    /^[0-9a-f-]{36}$/.test(item.id) &&
    (item.prior_answers === undefined || count_valid(0)(item.prior_answers)) &&
    nullable(item.request_id, string_valid) &&
    (item.request_id === null || request_id_pattern.test(item.request_id as string)) &&
    event_kinds_stored.includes(item.kind as EventKindStored) &&
    typeof item.include_sketch === 'boolean' &&
    (item.voiced === undefined ||
      (typeof item.voiced === 'number' && item.voiced > 0 && !item.include_sketch)) &&
    (item.voiced_peaks === undefined ||
      (item.voiced !== undefined && voice_peaks_valid(item.voiced_peaks))) &&
    (item.filmed === undefined ||
      (item.filmed === true && !item.include_sketch && item.selected_count === undefined)) &&
    (item.filmed_seconds === undefined ||
      (item.filmed === true && video_seconds_valid(item.filmed_seconds))) &&
    (item.cropped === undefined || (item.cropped === true && !item.include_sketch)) &&
    (item.pictures_count === undefined ||
      (item.cropped === true &&
        item.selected_count === undefined &&
        count_valid(2)(item.pictures_count) &&
        item.pictures_count <= pictures_count_max)) &&
    (item.selected_count === undefined ||
      (!item.include_sketch &&
        count_valid(1)(item.selected_count) &&
        item.selected_count <= selection_count_max)) &&
    (item.text === null || (request_text_valid(item.text) && (item.text as string).length > 0)) &&
    (item.workflow === undefined || workflow_mark_valid(item.workflow)) &&
    (item.agent_sent === undefined || item.agent_sent === true) &&
    (item.guest_name === undefined || person_name_clean(item.guest_name) === item.guest_name) &&
    nullable(item.sketch_hash, string_valid) &&
    (item.sketch_hash === null || document_hash_pattern.test(item.sketch_hash as string)) &&
    nullable(item.shapes_count, count_valid(0)) &&
    count_valid(0)(item.created_at_ms) &&
    event_states.includes(item.state as EventState) &&
    (item.stopped === undefined || (item.stopped === true && item.state === 'failed')) &&
    (item.checked === undefined ||
      (item.checked === true && event_state_terminal(item.state as EventState))) &&
    (item.question === undefined ||
      (!event_state_terminal(item.state as EventState) && question_valid(item.question))) &&
    status_valid(status) &&
    (reply === null ||
      (typeof reply === 'string' &&
        (reply.length <= message_length_max || reply_text_valid(reply)))) &&
    (item.heard === undefined ||
      ((item.voiced !== undefined || takes_named(item.text as string | null).length > 0) &&
        request_text_valid(item.heard) &&
        item.heard !== '')) &&
    takes_heard_valid(item) &&
    (item.draft === undefined ||
      (item.state === 'working' && reply_text_valid(item.draft) && item.draft !== '')) &&
    (item.steps === undefined || (item.state !== 'queued' && work_steps_valid(item.steps))) &&
    (item.said === undefined || (item.state !== 'queued' && work_said_valid(item.said))) &&
    nullable(item.answer_seq, count_valid(1)) &&
    nullable(item.answered_at_ms, count_valid(0)) &&
    (item.canvas_page === undefined ||
      (item.canvas_revision !== null && request_page_valid(item.canvas_page))) &&
    (item.page === undefined || request_page_valid(item.page)) &&
    nullable(item.canvas_revision, count_valid(1))
  )
}

assert(count_valid(1)(1) && !count_valid(1)(0), 'an answer is counted from one')
assert(count_valid(0)(count_max - 1) && !count_valid(0)(count_max), 'a count has an end')
assert(!chat_item_valid(null), 'nothing is not a message')
