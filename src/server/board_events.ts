import { addressed_to } from '../shared/addressed'
import { person_name_clean, person_name_length_max, plain_json_clean } from '../shared/multiplayer'
import { createHash } from 'node:crypto'
import {
  event_kept, selection_delivery_valid, selection_equal,
} from '../shared/chat_selection'
import { assert, AssertionError } from '../shared/assert'
import { chat_waiters_max, document_hash_pattern } from '../shared/constants'
import { document_hash, type DocumentRecord } from '../shared/document_hash'
import { pictures_count_max } from '../shared/chat_crop'
import { drawn_pictures } from '../shared/drawn_asks'
import { video_same, type VideoRef } from '../shared/chat_video'
import {
  event_kind_retired,
  turn_fits,
  turn_valid,
  type Turn,
  event_kinds_stored,
  event_pictures,
  event_request_complete,
  asked_hops_max,
  event_state_terminal,
  event_states,
  events_count_max,
  message_length_max,
  type Asked,
  type BoardEvent,
  reply_text_valid,
  request_id_pattern,
  request_page_valid,
  request_size_bytes_max,
  request_text_clean,
  request_text_valid,
  work_steps_added,
  work_steps_valid,
  work_said_added,
  work_said_valid,
  answer_after_said,
  type WorkStep,
  carried_message,
  retired_message,
  stopped_message,
  workflow_mark_valid,
  question_valid,
  recovery_question,
  type Question,
  type EventRequest,
  type EventKind,
  type EventState,
} from '../shared/whiteboard'
import { agent_message_valid, agent_messages_max, type AgentMessage } from '../shared/board_chat'
import { answer_titled, title_saved, title_valid } from '../shared/agent_marks'
import { envelope_decode, envelope_encode, event_journal_bytes_max, StorageError } from './storage'
import type { Disk } from './storage'
import { journal_assemble, type JournalState } from './approval_journal'
import { questions_held } from '../shared/open_questions'
import { asks_kept_add, asks_kept_read, asks_kept_write } from './board_asks_kept'
import { ask_kept_valid, asks_kept_max, type AskKept } from '../shared/board_asks'
import { shape_sanitized } from './board_multiplayer'

import {
  crop_images_read,
  crop_log_size,
  crop_log_max,
  image_keys,
  picture_beside_key,
  picture_key,
  type CropImages,
} from './crop_images'

import {
  initial_member, member_id_valid, member_saved, member_valid, type BoardMember,
} from '../shared/board_member'
import {
  board_id_pattern, board_label_key, board_name_clean, board_name_key, board_name_saved,
} from '../shared/board_session'
import { page_name_clean } from '../shared/page_name'
import { takes_named } from '../shared/take'

const lane = (event: BoardEvent) => (event.unpolled ? null : (event.claim?.id ?? 'initial'))

const delivery = (event: BoardEvent) => {
  if (terminal(event.state)) return 'ended'
  if (event.unpolled) return 'fresh'
  return event.state === 'queued' ? 'exposed' : 'claimed'
}

const deliverable = (event: BoardEvent) => {
  const kept = event_kept(event)
  return kept === event || event_valid(kept)
}

const person_ask = (event: BoardEvent) =>
  event.asked === undefined && event.agent_sent !== true && event.guest_name === undefined

const review = (checked_ms: number | null | undefined, checked: boolean) => {
  if ((checked_ms !== null && checked_ms !== undefined) === checked) return 'unchanged'
  return checked ? 'check' : 'uncheck'
}

const expose = (event: BoardEvent, claim?: BoardMember): BoardEvent => {
  assert(event.unpolled === true && event.state === 'queued', 'only fresh work acquires a consumer')
  const { unpolled: _, ...receipt } = event
  assert(!receipt.claim, 'queue admission never chooses an agent')
  return claim ? { ...receipt, claim } : receipt
}
const file = 'events.state'
const event_keys = new Set([
  'id',
  'kind',
  'sketch_hash',
  'created_at_ms',
  'state',
  'message',
  'draft',
  'heard',
  'takes_heard',
  'heard_recording',
  'steps',
  'said',
  'request_id',
  'text',
  'agent_sent',
  'guest_name',
  'workflow',
  'approval',
  'turn',
  'page',
  'page_name',
  'viewing_board',
  'viewing_board_name',
  'viewing_page',
  'viewing_page_name',
  'include_sketch',
  'selection',
  'selected_shapes',
  'crop',
  'crops',
  'voice',
  'video',
  'shapes_count',
  'revision_sent',
  'revision_answered',
  'canvas_page',
  'prior_answers',
  'answer_seq',
  'answered_at_ms',
  'title',
  'checked_at_ms',
  'unpolled',
  'interrupted',
  'stopped',
  'question',
  'claim',
  'asked',
  'held_for',
])

type StoredMessage = AgentMessage & { key: string }
type MessageLog = {
  messages: readonly StoredMessage[]
  retired_through_ms: number
  retired_keys: readonly string[]
}
const empty_log: MessageLog = { messages: [], retired_through_ms: -1, retired_keys: [] }
const retired_keys_max = 64 * events_count_max
const retired_keys_valid = (value: unknown): value is readonly string[] =>
  Array.isArray(value) &&
  value.length <= retired_keys_max &&
  value.every((key) => typeof key === 'string' && request_id_pattern.test(key)) &&
  new Set(value).size === value.length
const retired_keys_prune = (keys: readonly string[], watermark: number) =>
  keys.filter((key) => request_ms(key) > watermark)
const future_dated = (key: string | undefined, now_ms: number) =>
  key !== undefined && request_ms(key) > now_ms
const count_max = 2 ** 48
const terminal = event_state_terminal

export function approval_digest(hash: string, edit: unknown): string {
  assert(typeof hash === 'string', 'the frozen draft has a bundle hash')
  const decision = JSON.stringify([hash, typeof edit === 'string' ? edit.trim() : null])
  const digest = createHash('sha256').update(decision).digest('hex')
  assert(digest.length === 64, 'the decision has a fixed size')
  return digest
}

export type EventContext = {
  approval?: BoardEvent['approval']
  shared?: boolean
  png?: string
  picture?: string

  more?: readonly string[]
  revision_sent: number
  shapes_count?: number
  selected_shapes?: BoardEvent['selected_shapes']
  heard?: string
}

export type EventsChat = {
  readonly changes_count: number
  readonly answers_count: number
  readonly messages: readonly StoredMessage[]
  readonly events: readonly BoardEvent[]
}

type AnswerStamp = {
  turn?: Turn
  rebind?: boolean
  revision: number
  now_ms: number

  page?: (event: BoardEvent) => string | null | undefined
}

const answer_stamp = (event: BoardEvent, answered: AnswerStamp) => {
  const page = answered.page?.(event)
  const revision = page === null ? (event.revision_sent ?? answered.revision) : answered.revision
  return {
    revision_answered: revision,
    answered_at_ms: answered.now_ms,
    ...(typeof page === 'string' && { canvas_page: page }),
  }
}

type Counts = {
  retired_through_ms: number
  retired_keys: readonly string[]
  answers_count: number
  changes_count: number
}

export const handoff_change_max = count_max - 2
export type HandoffCut = { change: number; digest: string }

function words_kept(told: string | undefined, ending: boolean): Partial<BoardEvent> {
  if (told === undefined) return {}

  const { title, body } = ending ? answer_titled(told) : { title: null, body: told }
  const kept = request_text_clean(body)
  assert(body.length <= told.length, 'a title only takes words away')
  assert(title === null || (ending && title_valid(title)), 'only an ending is titled')
  return title === null ? { message: kept } : { message: kept, title }
}

function state_moves(from: EventState, to: EventState): boolean {
  assert(from !== to || !terminal(from), 'an end told again is settled before')

  if (terminal(from) || to === 'queued') return false

  if (from === 'queued' && to !== 'received') return false

  return !(from === 'working' && !terminal(to) && to !== 'working')
}

function turn_closed(
  prior: BoardEvent,
  state: EventState,
  message: string | undefined,
  events: readonly BoardEvent[],
): Turn | undefined {
  const open = prior.turn
  if (!terminal(state) || terminal(prior.state) || open?.part !== 'active') return undefined

  const answer_held = events.some(
    (event) => event.turn?.id === open.id && event.turn.part === 'answer',
  )
  const part: Turn['part'] = state === 'failed'
    ? 'stopped'
    : message === carried_message || answer_held ? 'carried' : 'answer'
  const closed = { id: open.id, part }
  assert(turn_fits(closed, state), 'a closed turn fits the state that ends it')
  assert(turn_valid(closed), 'a closed turn keeps its request and part')
  return closed
}

type Ending =
  | { kind: 'interrupted' }
  | { kind: 'stopped'; now_ms: number }
  | { kind: 'retired' }
  | { kind: 'left'; to: BoardMember }

function end_without_answer(event: BoardEvent, end: Ending): BoardEvent {
  assert(!terminal(event.state), 'only an open request can end')
  const { message: _, unpolled, draft: _draft, question: _question, ...history } = event
  const turn = event.turn && { id: event.turn.id, part: 'stopped' as const }
  const failed = { ...history, ...(turn && { turn }), state: 'failed' } as const
  switch (end.kind) {
    case 'interrupted':
      assert(!unpolled, 'only exposed work is interrupted')
      return { ...failed, interrupted: true }
    case 'stopped':
      return { ...failed, stopped: true, message: stopped_message, answered_at_ms: end.now_ms }
    case 'retired':
      return { ...failed, message: retired_message }
    case 'left': {
      assert(!!unpolled, 'only an unclaimed targeted request awaits a departed agent')
      return { ...failed, message: `${end.to.label} left the board.` }
    }
  }
}

function said_kept(prior: readonly WorkStep[] | undefined, said: string, now_ms: number) {
  assert(said !== '' && now_ms > 0, 'what is said has words and a time')
  const { body } = answer_titled(said)
  const kept = body.trim() === '' ? prior : work_said_added(prior, body.trim(), now_ms)
  assert(kept === undefined || kept.length >= (prior?.length ?? 0), 'nothing said is lost')
  return kept
}

type Progress =
  | { phase: 'working' | 'ended' }
  | { phase: 'draft'; draft: string }
  | { phase: 'spoken'; said: string; now_ms: number; draft: string | undefined }

const progress = (ending: boolean, draft?: string, said?: string, now_ms?: number): Progress => {
  if (said !== undefined) {
    assert(!ending && now_ms !== undefined, 'spoken words are dated while working')
    return { phase: 'spoken', said, now_ms, draft }
  }

  if (ending) return { phase: 'ended' }
  return draft === undefined ? { phase: 'working' } : { phase: 'draft', draft }
}

function said_words(
  kept: Partial<BoardEvent>,
  before: readonly WorkStep[] | undefined,
  update: Progress,
): { kept: Partial<BoardEvent>; said: readonly WorkStep[] | undefined } {
  if (update.phase === 'draft') return { kept: { ...kept, draft: update.draft }, said: before }
  if (update.phase === 'spoken') {
    if (update.draft !== undefined) kept = { ...kept, draft: update.draft }
    return { kept, said: said_kept(before, update.said, update.now_ms) }
  }
  if (update.phase !== 'ended' || before === undefined || kept.message === undefined) {
    return { kept, said: before }
  }
  const after = answer_after_said(before, kept.message)
  assert(after.answer !== '', 'an answer after things said still has words')
  assert(after.said.length >= before.length - 1, 'an answer takes at most the last thing said')
  return {
    kept: { ...kept, message: after.answer },
    said: after.said.length === 0 ? undefined : after.said,
  }
}

const told_again = (prior: BoardEvent, message?: string) => {
  const kept = words_kept(message, true).message

  if (kept === undefined || prior.said === undefined) return kept === prior.message

  return kept === prior.message || answer_after_said(prior.said, kept).answer === prior.message
}

type HeardAck = { listened: boolean; accepted: boolean; mark: Partial<BoardEvent> }

function heard_ack(prior: BoardEvent, heard: string | undefined): HeardAck {
  const recording = prior.heard_recording === true
  const fallback = !recording &&
    prior.takes_heard !== undefined && prior.heard === prior.takes_heard
  const accepted = heard !== undefined && !recording &&
    (prior.heard === undefined || fallback)
  const words = prior.heard !== undefined && !fallback ? prior.heard : heard
  const keep = words !== undefined &&
    (accepted || (prior.voice !== undefined && prior.heard !== undefined && !fallback))
  return {
    listened: words !== undefined && words !== prior.heard,
    accepted,
    mark: words === undefined ? {} : { heard: words, ...(keep && { heard_recording: true }) },
  }
}

export class BoardEvents {
  private constructor(
    private disk: Disk,
    private events: readonly BoardEvent[],
    private counts: Counts,
    private log = empty_log,
    private images: CropImages = new Map(),
  ) {}

  private videos_released = new Set<string>()

  private videos_shown: () => ReadonlySet<string> = () => new Set()

  private readonly watchers = new Set<() => void>()

  private staff: readonly BoardMember[] = []
  private attending: (member: string) => boolean = () => false

  staffed(members: readonly BoardMember[], attending: (member: string) => boolean) {
    assert(members.length <= count_max, 'a roster is bounded')
    assert(members.every(member_valid), 'a roster lists members')
    this.staff = members
    this.attending = attending
  }

  private open_to(event: BoardEvent, member: string): boolean {
    if (event.asked) return event.asked.to.id === member

    if (event.held_for) return event.held_for.id === member

    if (this.held(member)) return false

    if (event.approval?.target) return event.approval.target.id === member

    const labels = this.staff.map((m) => m.label)
    const named = addressed_to(event.text, labels)
    assert(named === null || labels.includes(named), 'a request names a current agent')
    return named === null || this.staff.find((m) => m.label === named)!.id === member
  }

  private held(member: string): boolean {
    assert(member.length > 0, 'a member is named')
    const held = this.events.some((event) => event.held_for?.id === member)
    assert(!held || this.events.length > 0, 'a member is held by a request')
    return held
  }

  static open(disk: Disk, cut?: HandoffCut, members?: readonly BoardMember[]): BoardEvents {
    const journal = BoardEvents.read(disk, cut, members)
    journal.retire_outstanding()
    return journal
  }

  private kept: readonly AskKept[] | null = []

  asks_kept(): readonly AskKept[] {
    assert(this.kept === null || this.kept.length <= asks_kept_max, 'the history is bounded')
    assert(this.events.length <= events_count_max, 'the requests are bounded')
    return this.kept ?? []
  }

  private asks_load(): void {
    try {
      this.kept = asks_kept_read(this.disk)
    } catch (error) {
      if (!(error instanceof StorageError)) throw error

      console.error(`${error.message} Home counts only the last requests; check the file.`)
      this.kept = null
    }

    assert(this.kept === null || this.kept.length <= asks_kept_max, 'the history read is bounded')
  }

  static read(disk: Disk, cut?: HandoffCut, members?: readonly BoardMember[]): BoardEvents {
    const bytes = disk.read(file)

    if (!bytes) {
      if (cut) throw new StorageError('Missing event journal after handoff.')

      const empty = new BoardEvents(disk, [], counts_empty())
      empty.asks_load()
      return empty
    }

    if (bytes.length > event_journal_bytes_max) {
      throw new StorageError('Oversized event journal.')
    }

    const decoded = envelope_decode(bytes, 'events')

    if (!decoded.ok) throw new StorageError('Damaged event journal.')

    let items: unknown

    try {
      items = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
    } catch {
      throw new StorageError('Event journal is not JSON.')
    }

    const legacy = Array.isArray(items)
    const counts = legacy ? counts_empty() : counts_read(items)
    const listed = legacy ? items : (items as { events?: unknown }).events
    const chat = items as { agent_chat?: unknown; chat_retired_keys?: unknown }
    const clean = member_clean_open(members, listed, chat.agent_chat)
    const events = events_read(listed, legacy, clean)
    const answered = events.flatMap((event) => (event.answer_seq ? [event.answer_seq] : []))

    const log = messages_read(chat.agent_chat, chat.chat_retired_keys ?? [], clean)
    answered.push(...log.messages.map((message) => message.answer_seq))

    if (events.some((event) => (event.prior_answers ?? 0) > counts.answers_count)) {
      throw new StorageError('Request is ordered past the last answer.')
    }

    if (answered.some((seq) => seq > counts.answers_count)) {
      throw new StorageError('An answer is numbered past the count.')
    }

    if (new Set(answered).size !== answered.length) throw new StorageError('Duplicate answer.')

    const images = crop_images_read((items as { crops?: unknown }).crops, events)

    const journal = new BoardEvents(disk, events, counts, log, images)
    journal.asks_load()

    if (cut) journal.apply_handoff(cut)

    return journal
  }

  private retire_outstanding(): void {
    const waiting = (event: BoardEvent) => event_kind_retired(event.kind) && !terminal(event.state)

    if (!this.events.some(waiting)) return

    const next = this.events.map((event) =>
      waiting(event) ? end_without_answer(event, { kind: 'retired' }) : event,
    )
    assert(next.length === this.events.length, 'retiring removes no request')
    assert(next.every(event_valid), 'retired requests are replayable')
    this.commit(next)
    assert(!this.outstanding().some((event) => event_kind_retired(event.kind)), 'none is left')
  }

  reconcile(members: readonly BoardMember[], left?: BoardMember) {
    const live = new Set(members.map((m) => m.id))
    assert(left === undefined || !live.has(left.id), 'an agent that left is no longer a member')
    const labels = [...members, ...(left ? [left] : [])].map((m) => m.label)
    const renewed = members.some((m) => m.label.toLowerCase() === left?.label.toLowerCase())
    const orphan = (event: BoardEvent) => {
      const holder = lane(event)
      return !terminal(event.state) && holder !== null && !live.has(holder)
    }

    const awaited = (event: BoardEvent): BoardMember | undefined => {
      if (!event.unpolled) return undefined
      const to = event.asked?.to ?? event.held_for ?? event.approval?.target
      if (to !== undefined) return live.has(to.id) ? undefined : to
      if (left === undefined || renewed) return undefined
      return addressed_to(event.text, labels) === left.label ? left : undefined
    }
    const unanswerable = (event: BoardEvent) => awaited(event) !== undefined

    if (!this.events.some((event) => orphan(event) || unanswerable(event))) return

    const next = this.events.map((event): BoardEvent => {
      const to = awaited(event)
      if (to !== undefined) return end_without_answer(event, { kind: 'left', to })

      if (!orphan(event)) return event

      return end_without_answer(event, { kind: 'interrupted' })
    })
    assert(next.every(event_valid), 'revocation retains replayable receipts')
    assert(
      next.every((e, i) => {
        const before = this.events[i]!
        return orphan(before) || unanswerable(before) || e === before
      }),
      'revocation cannot change a sibling’s receipt',
    )
    this.commit(next)
    assert(!this.events.some(orphan), 'only current members can have outstanding work')
    assert(!this.events.some(unanswerable), 'nothing waits on an agent that has gone')
  }

  workflow_renamed(id: string, events: readonly string[], to: string): void {
    assert(workflow_mark_valid({ id, name: to }), 'a rename carries a whole mark')
    const next = this.events.map((event) =>
      event.workflow?.id === id && event.workflow.name !== to
        ? { ...event, workflow: { id, name: to } }
        : event,
    )
    const titled = title_valid(to) ? to : (title_saved(to) ?? 'A drawing')
    const held = this.kept
    let kept: readonly AskKept[] | undefined

    if (held !== null) {
      const named = held.map((one) => {
        if (one.workflow !== true) return one
        const mine = one.workflow_id === id ||
          (one.workflow_id === undefined && events.includes(one.id))
        if (!mine) return one
        const retitled = one.title === titled ? one : { ...one, title: titled }
        return retitled.workflow_id === id ? retitled : { ...retitled, workflow_id: id }
      })
      if (named.some((one, i) => one !== held[i])) kept = named
    }

    const moved = next.some((event, i) => event !== this.events[i])

    if (!moved && kept === undefined) return

    assert(kept === undefined || kept.every(ask_kept_valid), 'a retitled ask is read back')
    assert(next.every(event_valid), 'a renamed request stays replayable')
    this.commit(
      next,
      this.counts.retired_through_ms,
      this.counts.answers_count,
      this.log,
      this.images,
      kept,
    )
  }

  crop_image(id: string, member = 'initial', place = 1) {
    const event = this.events.find((e) => e.id === id && lane(e) === member)

    if (!event?.crop || event.unpolled || terminal(event.state)) return null

    assert(lane(event) === member, 'only the claim holder can read attachment bytes')
    const pictures = event_pictures(event)
    const ref = pictures[place - 1]

    if (!Number.isInteger(place) || ref === undefined) return null

    const png = this.images.get(picture_key(event, place))
    assert(png !== undefined, 'every outstanding crop has verified bytes')
    const bytes = Buffer.from(png, 'base64')
    assert(bytes.length === ref.bytes, 'serve exactly the committed crop')
    return { bytes, ref, count: pictures.length }
  }

  voice_audio(id: string, member = 'initial') {
    const event = this.events.find((e) => e.id === id && lane(e) === member)

    if (!event?.voice || event.unpolled || terminal(event.state)) return null

    assert(lane(event) === member, 'only the claim holder can hear the recording')

    const audio = this.images.get(id)
    assert(audio !== undefined, 'every outstanding recording has its bytes')
    const bytes = Buffer.from(audio, 'base64')
    assert(bytes.length === event.voice.bytes, 'serve exactly the committed recording')
    return { bytes, ref: event.voice }
  }

  video_of(id: string, member = 'initial'): VideoRef | null {
    const event = this.events.find((e) => e.id === id && lane(e) === member)

    if (!event?.video || event.unpolled || terminal(event.state)) return null

    assert(lane(event) === member, 'only the claim holder can see the video')
    assert(event.include_sketch === false, 'a video goes without the sketch')
    return event.video
  }

  videos_open(events: readonly BoardEvent[] = this.events): Set<string> {
    const named = new Set<string>()

    for (const event of events) {
      if (event.video && !terminal(event.state)) named.add(event.video.sha256)
    }

    assert(named.size <= events_count_max, 'a request names at most one video')
    assert([...named].every((hash) => hash.length === 64), 'a video is named by its sha256')
    return named
  }

  latest(): BoardEvent | undefined {
    const last = this.events.at(-1)
    assert((last === undefined) === (this.events.length === 0), 'only empty journals lack a tail')
    return last
  }

  find(id: string): BoardEvent | undefined {
    const found = this.events.find((event) => event.id === id)
    assert(found === undefined || found.id === id, 'an event is found by its id')
    assert(found === undefined || event_valid(found), 'a kept event is whole')
    return found
  }

  outstanding(member?: string): BoardEvent[] {
    const pending = this.events.filter(
      (e) => !terminal(e.state) && (member === undefined || lane(e) === member) && deliverable(e),
    )
    assert(pending.length <= events_count_max, 'the poll response fits the journal bound')
    assert(
      pending.every((event) => !terminal(event.state)),
      'terminal events cannot wake a host',
    )
    return pending
  }

  answering(member: string): BoardEvent[] {
    const named = this.events.filter(
      (e) => e.unpolled === true && !terminal(e.state) && e.asked?.to.id === member &&
        deliverable(e),
    )
    const answering = [...this.outstanding(member), ...named]
    assert(named.every((event) => lane(event) === null), 'an untaken question is in no lane')
    assert(answering.length <= events_count_max, 'what a member answers fits the journal bound')
    return answering
  }

  eligible(member?: string, listening = false): BoardEvent[] {
    if (member === undefined) {
      const anyone = (e: BoardEvent) =>
        (e.asked === undefined || e.asked.to.id === initial_member.id) &&
        (e.held_for === undefined || e.held_for.id === initial_member.id) &&
        (e.approval?.target === undefined || e.approval.target.id === initial_member.id)
      return this.outstanding().filter((e) => anyone(e) && (e.unpolled || lane(e) === 'initial'))
    }

    const held = this.outstanding(member)

    assert(
      held.every((e) => !e.unpolled),
      'what a member holds has been shown to it',
    )
    const idle = (m: BoardMember) =>
      this.attending(m.id) && this.outstanding(m.id).length === 0 && !this.held(m.id)
    const spare = this.staff.some((m) => m.id !== member && idle(m))
    const labels = this.staff.map((m) => m.label)
    const taken: BoardEvent[] = []

    for (const event of this.events) {
      if (
        !event.unpolled || terminal(event.state) || !deliverable(event) ||
        !this.open_to(event, member)
      ) continue

      const named =
        event.asked !== undefined ||
        event.held_for !== undefined ||
        event.approval?.target !== undefined ||
        addressed_to(event.text, labels) !== null
      const unburdened = held.length + taken.length === 0

      if (named || unburdened || (listening && !spare)) taken.push(event)
    }

    assert(taken.length <= events_count_max, 'what is taken fits the queue')
    return [...held, ...taken]
  }

  handoff() {
    const counts = { unpolled: 0, queued: 0, received: 0, working: 0 }
    const hash = createHash('sha256')
    const pending = this.outstanding()
    const deliveries = []

    for (const event of pending) {
      const { id, state } = event
      assert(state !== 'updated' && state !== 'failed', 'only unresolved deliveries are counted')
      const bucket = event.unpolled ? 'unpolled' : state
      counts[bucket]++

      if (!event.unpolled) deliveries.push({ id, state })

      hash.update(`${id}:${bucket};`)
    }

    const exposed = counts.queued + counts.received + counts.working
    assert(exposed + counts.unpolled === pending.length, 'each unresolved event counts once')
    const cut = { change: this.counts.changes_count, digest: hash.digest('hex') }
    assert(deliveries.length === exposed, 'only exposed unfinished identities are reviewed')
    return { counts, cut, deliveries }
  }

  apply_handoff(cut: HandoffCut): void {
    if (this.counts.changes_count > cut.change) return

    const { counts, cut: actual } = this.handoff()

    if (
      counts.received + counts.queued + counts.working === 0 ||
      actual.change !== cut.change ||
      actual.digest !== cut.digest
    ) {
      throw new StorageError('The handoff does not match this event journal.')
    }

    const next = this.events.map((event): BoardEvent => {
      const phase = delivery(event)
      if (phase === 'ended' || phase === 'fresh') return event

      return end_without_answer(event, { kind: 'interrupted' })
    })
    assert(
      next.some((event, i) => event !== this.events[i]),
      'a cut interrupts exposed work',
    )
    assert(next.every(event_valid), 'the next journal write can persist every archived receipt')
    const kept = this.videos_open(next)

    for (const hash of this.videos_open()) if (!kept.has(hash)) this.videos_released.add(hash)

    this.events = next
    const images = new Map(this.images)

    for (const event of next) {
      if (images.size === 0) break
      if (event.interrupted) for (const key of image_keys(event.id)) images.delete(key)
    }

    this.images = images
    this.counts = { ...this.counts, changes_count: cut.change + 1 }
    this.changed()
    assert(this.counts.changes_count < count_max, 'the handoff change fits the journal')
    assert(
      this.outstanding().every((event) => event.unpolled),
      'no interrupted work is offered',
    )
  }

  poll(claim?: BoardMember): BoardEvent[] {
    const member = claim?.id ?? 'initial'

    const fresh = new Set(this.eligible(claim?.id).filter((e) => delivery(e) === 'fresh'))

    if (fresh.size) {
      this.commit(this.events.map((event) => (fresh.has(event) ? expose(event, claim) : event)))
    }

    const pending = this.outstanding(member)
    assert(
      pending.every((event) => lane(event) === member),
      'poll stays within the member lane',
    )
    assert(
      pending.every((event) => !event.unpolled),
      'all exposed work fences a handoff',
    )
    return pending.map(event_kept)
  }

  stream_next(seen: Set<string>, claim?: BoardMember): BoardEvent | null {
    const member = claim?.id ?? 'initial'
    assert(seen.size <= events_count_max, 'per-connection delivery memory fits the queue')
    const pending = this.eligible(claim?.id, true)

    for (const id of seen) {
      if (!pending.some((event) => event.id === id)) seen.delete(id)
    }

    assert(seen.size <= pending.length, 'remember only unfinished deliveries')
    const event = pending.find((item) => !seen.has(item.id))

    if (!event) return null

    assert(!event_kind_retired(event.kind), 'stream catch-up excludes retired work')

    if (delivery(event) !== 'fresh') {
      assert(lane(event) === member, 'a reconnect can replay only its own delivery')
      return event
    }

    assert(event.state === 'queued', 'only queued work is eligible for assignment')
    const exposed = expose(event, claim)
    assert(lane(exposed) === member, 'the ready reader owns the exposure')
    this.commit(this.events.map((item) => (item === event ? exposed : item)))
    assert(exposed.state === 'queued', 'only a new request can be exposed for the first time')
    assert(this.events.includes(exposed), 'a streamed request fences takeover before send')
    return exposed
  }

  stream_send(seen: Set<string>, claim: BoardMember | undefined, send: (e: BoardEvent) => number) {
    const before = this.events
    const event = this.stream_next(seen, claim)

    if (!event) return null

    const sent = send(event)

    if (sent === 0) {
      const original = before.find((item) => item.id === event.id)
      assert(original !== undefined, 'the attempted request existed before the claim')

      if (delivery(original) === 'fresh') {
        assert(delivery(event) === 'exposed', 'a drop rolls back only the first frame')
        assert(this.events.includes(event), 'frame admission and drop are synchronous')
        this.commit(this.events.map((item) => (item === event ? original : item)))
      }
    }

    return sent
  }

  watch(wake: () => void): (() => void) | null {
    assert(typeof wake === 'function', 'a watcher is told by a call')
    assert(this.watchers.size <= chat_waiters_max, 'watchers are bounded')

    if (this.watchers.size === chat_waiters_max) return null

    this.watchers.add(wake)
    return () => void this.watchers.delete(wake)
  }

  listeners_changed(): void {
    assert(this.watchers.size <= chat_waiters_max, 'watchers are bounded')
    this.changed()
  }

  private changed(): void {
    assert(this.watchers.size <= chat_waiters_max, 'watchers are bounded')
    const told = [...this.watchers]
    this.watchers.clear()

    for (const wake of told) wake()

    assert(this.watchers.size <= chat_waiters_max, 'a watcher told may watch again')
  }

  chat(): EventsChat {
    const { changes_count, answers_count } = this.counts
    assert(this.events.length <= events_count_max, 'the conversation fits the journal bound')
    assert(Number.isSafeInteger(changes_count) && changes_count >= 0, 'changes are counted')
    const kept = this.events.map(event_kept)
    const events = kept.every((event, at) => event === this.events[at]) ? this.events : kept
    return { changes_count, answers_count, events, messages: this.log.messages }
  }

  say(key: string, text: string, now_ms: number, author?: BoardMember) {
    assert(request_id_pattern.test(key), 'a replay key carries its retirement time')
    assert(reply_text_valid(text), 'only bounded standalone text enters the journal')
    const member = author?.id ?? 'initial'
    const prior = this.log.messages.find(
      (message) => message.key === key && (message.author?.id ?? 'initial') === member,
    )

    if (prior) return prior.text === text ? prior : 'conflict'

    const stamp = request_ms(key)
    let watermark = this.log.retired_through_ms
    let future = retired_keys_prune(this.log.retired_keys, watermark)

    if (stamp <= watermark || future.includes(key)) return 'expired'

    if (stamp > now_ms + 300_000) return 'clock'

    const held = this.log.messages.filter((message) => future_dated(message.key, now_ms)).length
    if (future_dated(key, now_ms) && future.length + held >= retired_keys_max) return 'full'

    const messages = this.log.messages.slice()

    if (messages.length === agent_messages_max) {
      const held = questions_held(this.events, messages)
      const index = Math.max(0, messages.findIndex((one) => !held.has(one)))
      const oldest = messages[index]!
      const retired = request_ms(oldest.key)
      if (retired <= now_ms) watermark = Math.max(watermark, retired)
      else if (!future.includes(oldest.key)) {
        if (future.length === retired_keys_max) return 'full'
        future = [...future, oldest.key]
      }
      messages.splice(index, 1)
      future = retired_keys_prune(future, watermark)
    }

    const answer_seq = this.counts.answers_count + 1
    const message = { key, text, created_at_ms: now_ms, answer_seq, ...(author && { author }) }
    assert(agent_message_valid(message), 'a new message is replayable')
    messages.push(message)
    this.commit(this.events, this.counts.retired_through_ms, answer_seq, {
      messages,
      retired_through_ms: watermark,
      retired_keys: future,
    })
    assert(this.log.messages.at(-1) === message, 'only acknowledge the durable message')
    return message
  }

  approval(draft: string, hash: string, edit: unknown, legacy: string | null = null) {
    const event = this.events.find((one) => one.approval?.draft === draft)

    if (!event) return null

    assert(event.guest_name !== undefined, 'only a guest submission needs approval')
    assert(event.request_id !== undefined, 'accepted drafts have retry keys')

    if (edit !== undefined && typeof edit !== 'string') return 'conflict' as const

    if (event.approval?.digest !== approval_digest(hash, edit) &&
      (legacy === null || event.approval?.digest !== approval_digest(legacy, edit))) {
      return 'conflict' as const
    }

    return { event_id: event.id, request_id: event.request_id }
  }

  approval_recorded(draft: string): boolean {
    assert(draft.length > 0, 'an approval names its draft')
    return this.events.some((one) => one.approval?.draft === draft)
  }

  replay(kind: EventKind, hash: string, request: EventRequest) {
    if (!request.request_id) return null

    const prior = this.events.find((e) => e.request_id === request.request_id)

    if (!prior) {
      if (request_ms(request.request_id) <= this.counts.retired_through_ms) return 'expired'
      return this.counts.retired_keys.includes(request.request_id) ? 'expired' : null
    }

    const sketch = request.include_sketch !== false

    if (prior.kind !== kind || prior.text !== request.text) return 'conflict'

    if ((prior.include_sketch !== false) !== sketch) return 'conflict'

    if (request.crop?.sha256 !== prior.crop?.sha256) return 'conflict'

    if (pictures_named(request) !== pictures_named(prior)) return 'conflict'

    if (request.voice?.sha256 !== prior.voice?.sha256) return 'conflict'

    if (!video_same(request.video, prior.video)) return 'conflict'

    if (!selection_equal(request.selection, prior.selection)) return 'conflict'

    if (sketch && prior.sketch_hash !== hash) return 'conflict'

    assert(prior.request_id === request.request_id, 'retry returns its own receipt')
    assert(event_valid(prior), 'replay only echoes validated durable events')
    return prior
  }

  queue(
    kind: EventKind,
    hash: string,
    now_ms: number,
    id: string,
    request: EventRequest = {},
    context: EventContext | null = null,
    asked?: Asked,
  ) {
    assert(!this.events.some((item) => item.id === id), 'event ids are unique')
    assert(event_request_complete(request), 'words alone were checked at the handshake server')
    const replay = this.replay(kind, hash, request)

    if (replay !== null) return replay

    if (request.request_id && request_ms(request.request_id) > now_ms + 300_000) return 'clock'

    const held = this.events.filter((item) => future_dated(item.request_id, now_ms)).length
    if (future_dated(request.request_id, now_ms) &&
      this.counts.retired_keys.length + held >= retired_keys_max) return 'full'
    const event = event_create({ kind, hash, now_ms, id, request, context, asked })
    if (event.guest_name !== undefined && !delivery_fits(event)) return 'selection_too_large'

    const events = this.events.slice()
    let watermark = this.counts.retired_through_ms
    let kept: readonly AskKept[] | undefined, retired: BoardEvent | undefined
    let future = this.counts.retired_keys
    if (events.length === events_count_max) {
      const cut = this.retire_full(events, watermark, now_ms)
      if (cut === null) return 'full'
      retired = cut.retired
      kept = cut.kept
      watermark = cut.watermark
      future = cut.future
    }
    if (asked || context?.shared || this.log.messages.length) {
      event.prior_answers = this.counts.answers_count
    }

    assert(event_valid(event), 'new events are replayable')
    const images = new Map(this.images)

    if (event.crop || event.voice) {
      assert(typeof context?.png === 'string', 'a new image reference must be backed by pixels')

      const beside = event.voice && event.crop ? context.picture : undefined
      assert(!(event.voice && event.crop) || typeof beside === 'string', 'both were sent')
      const more = context.more ?? []
      assert(more.length === (event.crops?.length ?? 0), 'every picture named was sent')
      const added = [context.png, beside ?? '', ...more].reduce((sum, s) => sum + s.length, 0)

      if (crop_log_size(images) + added > crop_log_max) return 'crop_full'

      images.set(id, context.png)

      if (beside !== undefined) images.set(picture_beside_key(id), beside)

      more.forEach((png, index) => images.set(picture_key(event, index + 2), png))
    }

    const next = [...events, event]
    this.commit(next, watermark, this.counts.answers_count, this.log, images, kept, retired, future)
    assert(this.latest() === event, 'the queued event is durable before delivery')
    assert(selection_equal(event.selection, request.selection), 'the receipt preserves scope')
    assert(lane(event) === null && !event.claim, 'Send persists an unclaimed question')
    return event
  }

  ask(
    asked: Omit<Asked, 'hops'>,
    hash: string,
    now_ms: number,
    id: string,
    request: EventRequest,
    held: number = this.held_hops(asked.by.id),
    waited_on = false,
  ) {
    assert(asked.board !== undefined || asked.by.id !== asked.to.id, 'an agent asks another')
    assert(request.include_sketch === false && !!request.text, 'an agent asks in words alone')
    assert(Number.isSafeInteger(held) && held >= 0 && held <= asked_hops_max, 'held hops bound')
    const replay = this.replay('sketch_notify', hash, request)

    if (replay !== null) {
      if (typeof replay === 'string') return replay

      const same =
        replay.asked?.by.id === asked.by.id &&
        replay.asked.to.id === asked.to.id &&
        replay.asked.board === asked.board
      return same ? replay : 'conflict'
    }

    const hops = 1 + held

    const wait = hops > asked_hops_max ? 'too_deep' : waited_on ? 'waiting_on_you' : 'free'
    if (wait !== 'free') return wait

    const event = this.queue('sketch_notify', hash, now_ms, id, request, null, { ...asked, hops })
    assert(typeof event === 'string' || event.asked?.hops === hops, 'the request keeps its hops')
    return event
  }

  held_hops(member: string): number {
    const held = this.outstanding(member).map((event) => event.asked?.hops ?? 0)
    const hops = Math.max(0, ...held)
    assert(hops <= asked_hops_max, 'no request held is past the most')
    return hops
  }

  asked_by(id: string, member: string, board?: string): BoardEvent | null {
    const mine = (e: BoardEvent) => e.asked?.by.id === member && e.asked.board === board
    const event = this.events.find((e) => e.id === id && mine(e)) ?? null
    assert(event === null || event.asked !== undefined, 'only an asked request is read back')
    return event
  }

  private turn_allowed(
    prior: BoardEvent,
    state: EventState,
    turn: Turn,
    rebind: boolean | undefined,
  ): boolean {
    assert(this.events.includes(prior), 'a turn is scoped to the current journal')
    assert(lane(prior) !== null, 'the request has been exposed')
    if (!turn_fits(turn, state)) return false
    const changed = prior.turn !== undefined && prior.turn.id !== turn.id
    if (changed) {
      const own = turn.id === prior.id && turn.part === 'active'
      if (terminal(prior.state) || (!rebind && !own)) return false
    } else if (prior.turn && terminal(prior.state)) {
      return prior.turn.part === turn.part
    }
    if (turn.part === 'answer' && (rebind !== true || prior.id !== turn.id) &&
      this.events.some(event =>
        event !== prior && event.turn?.id === turn.id && event.turn.part === 'answer',
      )) return false
    if (turn.id === prior.id || (prior.turn !== undefined && !changed)) return true
    if (prior.asked || prior.guest_name !== undefined) return false
    const anchor = this.events.find(event => event.id === turn.id)
    if (!anchor) return terminal(state)
    const opening = rebind === true
    return !anchor.asked && anchor.guest_name === undefined &&
      lane(anchor) === lane(prior) && (opening || !anchor.turn || anchor.turn.id === turn.id)
  }

  ack(
    id: string,
    state: EventState,
    message?: string,
    answered?: AnswerStamp,
    member?: string,
    draft?: string,
    heard?: string,
    said?: string,
  ): BoardEvent | 'missing' | 'transition' {
    const prior = this.events.find((event) => event.id === id)

    if (!prior || lane(prior) !== (member ?? 'initial')) return 'missing'

    const text = message === undefined ? undefined : request_text_clean(message)
    const turn = answered?.turn ?? turn_closed(prior, state, message, this.events)
    if (turn && !this.turn_allowed(prior, state, turn, answered?.rebind)) return 'transition'
    const joined = turn !== undefined && !terminal(prior.state) && prior.turn?.id !== turn.id
    const restated = !terminal(state) && message !== undefined && message !== prior.message

    const drafted = state === 'working' && draft !== undefined && draft !== prior.draft

    if (heard !== undefined && (!prior.voice || terminal(state))) return 'transition'

    const ack_heard = heard_ack(prior, heard)
    const spoke = state === 'working' && said !== undefined && answered !== undefined

    if (prior.state === state && !joined && !restated && !drafted && !ack_heard.listened &&
      !spoke && !ack_heard.accepted) {
      if (member && terminal(state) && prior.interrupted) return 'transition'

      if (prior.claim && terminal(state) && !told_again(prior, message)) return 'transition'

      return prior
    }

    if (!state_moves(prior.state, state)) return 'transition'

    const { message: _, unpolled: _u, draft: _d, said: said_before, question, ...rest } = prior
    const ending = terminal(state)

    const told = message ?? (prior.state === state ? prior.message : undefined)
    const written = state === 'working' ? (draft ?? prior.draft) : undefined
    const answers_count = this.counts.answers_count + (ending ? 1 : 0)
    const steps = steps_after(prior, restated ? text : undefined, answered?.now_ms)
    const spoken = progress(ending, written, spoke ? said : undefined, answered?.now_ms)
    const words = said_words(words_kept(told, ending), said_before, spoken)
    const updated: BoardEvent = {
      ...rest,
      ...(turn && { turn }),
      ...(steps === undefined ? {} : { steps }),
      ...(words.said === undefined ? {} : { said: words.said }),
      ...(member === 'initial' && !rest.claim && { claim: initial_member }),
      state,
      ...words.kept,
      ...ack_heard.mark,
      ...(question !== undefined && !ending && { question }),
      ...(ending ? { answer_seq: answers_count } : {}),
      ...(ending && answered && answer_stamp(prior, answered)),
    }
    assert(event_valid(updated), 'acknowledgements are replayable')
    const next = this.events.map((item) => (item === prior ? updated : item))
    assert(next.length === this.events.length, 'acknowledgement never removes a request')
    assert(updated.sketch_hash === prior.sketch_hash, 'the source does not move on receipt')
    this.commit(next, this.counts.retired_through_ms, answers_count)
    assert(this.events.includes(updated), 'the acknowledgement is durable')
    return updated
  }

  private kept_through_stop(item: BoardEvent, head: string | undefined): boolean {
    assert(!terminal(item.state), 'only open work is kept')
    assert(item.asked === undefined, 'another agent’s question is not a person’s')
    const own = person_ask(item) && item.workflow === undefined && item.held_for === undefined
    if (!own || head === undefined || item.id === head) return false
    if (item.turn !== undefined && item.turn.id !== head) return true

    return !this.events.some((event) =>
      event.turn?.id === head &&
      (event.said ?? []).some(({ at_ms }) => at_ms >= item.created_at_ms),
    )
  }

  asker_ended(member: string, now_ms: number, board?: string): boolean {
    assert(member !== '', 'an ended agent is named')
    const theirs = (event: BoardEvent) =>
      !terminal(event.state) && event.asked?.by.id === member && event.asked.board === board
    if (!this.events.some(theirs)) return false

    const next = this.events.map((event) =>
      theirs(event) ? end_without_answer(event, { kind: 'stopped', now_ms }) : event)
    assert(next.every(event_valid), 'a cancelled question is replayable')
    this.commit(next)
    assert(!this.events.some(theirs), 'an ended agent waits for nothing')
    return true
  }

  stop(
    id: string,
    now_ms: number,
    along: readonly string[] = [],
    ended_events?: BoardEvent[],
  ): BoardEvent | 'missing' | 'ended' {
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'a stop happens at a time')
    const prior = this.events.find((event) => event.id === id)

    if (!prior || prior.asked !== undefined) return 'missing'

    if (terminal(prior.state)) return 'ended'

    const stopped = end_without_answer(prior, { kind: 'stopped', now_ms })
    assert(event_valid(stopped), 'a stopped request is replayable')
    const head = prior.turn?.part === 'active' ? prior.turn.id : undefined
    const next = this.events.map((item) => {
      if (item === prior) return stopped
      if (item.asked || terminal(item.state) || lane(item) !== lane(prior)) return item
      const mate = head !== undefined && item.turn?.part === 'active' && item.turn.id === head
      if (!mate && !along.includes(item.id)) return item
      if (this.kept_through_stop(item, head)) return item
      const ended = end_without_answer(item, { kind: 'stopped', now_ms })
      assert(event_valid(ended), 'a stopped turn member is replayable')
      ended_events?.push(ended)
      return ended
    })
    assert(next.length === this.events.length, 'stopping never removes a request')
    this.commit(next)
    assert(this.events.includes(stopped), 'the stop is durable')
    ended_events?.unshift(stopped)
    return stopped
  }

  check(id: string, checked: boolean, now_ms: number): BoardEvent | AskKept | 'missing' | 'open' {
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'a tick happens at a time')
    const prior = this.events.find((event) => event.id === id)

    if (!prior) return this.kept_check(id, checked, now_ms)

    if (prior.asked !== undefined) return 'missing'

    if (!terminal(prior.state)) return 'open'

    const change = review(prior.checked_at_ms, checked)
    if (change === 'unchanged') return prior

    const { checked_at_ms: _, ...rest } = prior
    const ticked: BoardEvent = change === 'check' ? { ...rest, checked_at_ms: now_ms } : rest
    assert(event_valid(ticked), 'a tick is replayable')
    const next = this.events.map((item) => (item === prior ? ticked : item))
    assert(next.length === this.events.length, 'a tick never removes a request')
    this.commit(next)
    assert(this.events.includes(ticked), 'the tick is durable')
    return ticked
  }

  private kept_check(id: string, checked: boolean, now_ms: number): AskKept | 'missing' {
    const prior = this.kept?.find((one) => one.id === id)

    if (!prior) return 'missing'

    const change = review(prior.checked_at_ms, checked)
    if (change === 'unchanged') return prior

    const ticked: AskKept = { ...prior, checked_at_ms: change === 'check' ? now_ms : null }
    assert((ticked.checked_at_ms !== null) === checked, 'the tick is as asked')
    const next = this.kept!.map((one) => (one === prior ? ticked : one))
    assert(next.length === this.kept!.length, 'a tick never removes an ask')
    try {
      asks_kept_write(this.disk, next)
    } catch (error) {
      try {
        this.kept = asks_kept_read(this.disk)
      } catch {
        this.kept = null
      }
      throw error
    }
    this.kept = next
    this.changed()
    return ticked
  }

  takes_heard(id: string, words: string): BoardEvent | 'missing' | 'kept' {
    assert(request_text_valid(words) && words.length > 0, 'heard words are words')
    const prior = this.events.find((event) => event.id === id)

    if (!prior || prior.asked !== undefined || takes_named(prior.text).length === 0) {
      return 'missing'
    }

    if (prior.takes_heard !== undefined) return 'kept'

    const heard: BoardEvent = {
      ...prior,
      takes_heard: words,
      ...(prior.heard === undefined && { heard: words }),
    }
    assert(event_valid(heard), 'heard words are replayable')
    const next = this.events.map((item) => (item === prior ? heard : item))
    assert(next.length === this.events.length, 'words never remove a request')
    this.commit(next)
    assert(this.events.includes(heard), 'the words are durable')
    return heard
  }

  takes_unheard(): BoardEvent[] {
    const unheard = (event: BoardEvent) =>
      event.asked === undefined &&
      event.takes_heard === undefined &&
      takes_named(event.text).length > 0
    return this.events.filter(unheard)
  }

  question(id: string, member: string, asked: Question): BoardEvent | 'missing' | 'transition' {
    assert(question_valid(asked) && asked.chosen === undefined, 'a question is asked unanswered')
    assert(asked.after === undefined, 'only the board says when a question came')
    const prior = this.events.find((event) => event.id === id)

    if (!prior || lane(prior) !== member) return 'missing'

    if (prior.state !== 'received' && prior.state !== 'working') return 'transition'

    if (prior.question?.key === asked.key) return prior

    const question = { ...asked, after: this.counts.answers_count }
    const updated: BoardEvent = { ...prior, question }
    assert(event_valid(updated), 'a question is replayable')
    this.commit(this.events.map((item) => (item === prior ? updated : item)))
    assert(this.events.includes(updated), 'the question is durable')
    return updated
  }

  choose(id: string, key: string, choice: number): BoardEvent | 'missing' | 'transition' {
    const prior = this.events.find((event) => event.id === id)

    if (!prior || prior.question?.key !== key) return 'missing'

    const decision = prior.question.chosen === undefined ? 'pending'
      : prior.question.chosen === choice ? 'replay' : 'conflict'
    if (decision === 'replay') return prior

    if (decision === 'conflict') return 'transition'

    if (!Number.isSafeInteger(choice) || choice < 0 || choice >= prior.question.choices.length) {
      return 'transition'
    }

    const updated: BoardEvent = { ...prior, question: { ...prior.question, chosen: choice } }
    const { text, choices } = prior.question
    if (text === recovery_question.text && choice === 1 &&
      choices[choice] === recovery_question.choices[choice]) delete updated.turn
    assert(event_valid(updated), 'an answered question is replayable')
    assert(updated.state === prior.state, 'an answer to a question does not end the request')
    this.commit(this.events.map((item) => (item === prior ? updated : item)))
    assert(this.events.includes(updated), 'the choice is durable')
    return updated
  }

  private retire_full(events: BoardEvent[], watermark: number, now_ms: number): {
    retired: BoardEvent
    kept?: readonly AskKept[]
    watermark: number
    future: readonly string[]
  } | null {
    const future = retired_keys_prune(this.counts.retired_keys, watermark)
    const held = questions_held(events, this.log.messages)
    const protected_event = (item: BoardEvent) => this.keeper?.(item) === true
    const free = events.findIndex(
      (item) => terminal(item.state) && !held.has(item) && !protected_event(item),
    )
    const index = free >= 0
      ? free
      : events.findIndex((item) => terminal(item.state) && !protected_event(item))
    if (index < 0) return null
    const retired = events.splice(index, 1)[0]
    assert(retired !== undefined && terminal(retired.state), 'only terminal events are retired')
    const kept = this.kept !== null && person_ask(retired)
      ? asks_kept_add(this.kept, retired)
      : undefined
    const key = retired.request_id
    if (key === undefined || future.includes(key)) {
      return { retired, kept, watermark, future }
    }
    const stamp = request_ms(key)
    const raised = stamp <= now_ms ? Math.max(watermark, stamp) : watermark
    assert(stamp <= now_ms || future.length < retired_keys_max, 'a future key has its place')
    const token = stamp <= now_ms ? future : [...future, key]
    return { retired, kept, watermark: raised, future: retired_keys_prune(token, raised) }
  }

  private commit(
    next: readonly BoardEvent[],
    watermark = this.counts.retired_through_ms,
    answers_count = this.counts.answers_count,
    log = this.log,
    images = this.images,
    kept?: readonly AskKept[],
    retired?: BoardEvent,
    future = this.counts.retired_keys,
  ): void {
    assert(next.length > 0 || log.messages.length > 0, 'a commit retains a request or a message')
    assert(next.length <= events_count_max, 'event history fits')
    assert(log.messages.length <= agent_messages_max, 'agent messages fit their separate budget')
    assert(watermark >= this.counts.retired_through_ms, 'expired requests never become fresh')
    assert(answers_count >= this.counts.answers_count, 'answers are never unnumbered')
    const requests = next.flatMap((item) => (item.request_id ? [item.request_id] : []))
    assert(new Set(requests).size === requests.length, 'each replay key has one receipt')
    const changes_count = this.counts.changes_count + 1
    assert(changes_count < count_max, 'the change counter stays exact')
    const crops = new Map(images)

    for (const event of next) {
      if (crops.size === 0) break
      if (terminal(event.state)) for (const key of image_keys(event.id)) crops.delete(key)
    }

    const { state, encoded } = journal_payload(
      next, crops, log, watermark, answers_count, changes_count, future,
    )
    const approval = next.some((event) => !!event.approval)

    if (retired !== undefined) this.retirement?.(retired)

    try {
      this.disk.transaction(() => {
        if (kept !== undefined) asks_kept_write(this.disk, kept)
        this.disk.journal_write(state, encoded, approval)
      })
    } catch (error) {
      let written: Uint8Array | null = null
      try {
        written = this.disk.read(file)
      } catch {
        assert(false, 'cannot determine the durable event journal; restart required')
      }
      if (written === null || !Buffer.from(encoded).equals(written)) throw error
    }

    assert(new Set(next.map((e) => e.id)).size === next.length, 'each id is addressable')
    const released = this.videos_open()
    const kept_videos = this.videos_open(next)
    this.events = next
    this.images = crops
    this.log = log
    this.counts = {
      retired_through_ms: watermark, retired_keys: future, answers_count, changes_count,
    }
    if (kept !== undefined) this.kept = kept
    this.changed()
    this.observer?.(next)
    for (const hash of this.videos_released) released.add(hash)
    this.videos_released = new Set()
    this.videos_remove([...released].filter((hash) => !kept_videos.has(hash)))
  }

  private observer: ((events: readonly BoardEvent[]) => void) | null = null

  private retirement: ((event: BoardEvent) => void) | null = null

  private keeper: ((event: BoardEvent) => boolean) | null = null

  kept_by(keeper: (event: BoardEvent) => boolean): void {
    assert(this.keeper === null, 'one keeper of retired requests')
    this.keeper = keeper
    assert(this.keeper === keeper, 'the journal reports what it keeps')
  }

  retired_by(retire: (event: BoardEvent) => void): void {
    assert(this.retirement === null, 'one observer of retired requests')
    this.retirement = retire
    assert(this.retirement !== null, 'the journal reports retired requests')
  }

  observed_by(observer: (events: readonly BoardEvent[]) => void): void {
    assert(this.observer === null, 'one observer of a journal')
    this.observer = observer
    assert(this.observer !== null, 'the journal is observed')
  }

  videos_shown_by(shown: () => ReadonlySet<string>): void {
    assert(typeof shown === 'function', 'the canvas is asked as it changes')
    this.videos_shown = shown
  }

  private videos_remove(hashes: readonly string[]): void {
    assert(hashes.length <= events_count_max, 'a write ends at most every request')
    const open = this.videos_open()
    assert(hashes.every((hash) => !open.has(hash)), 'only a video let go goes')
    const shown = hashes.length === 0 ? new Set<string>() : this.videos_shown()

    for (const hash of hashes.filter((hash) => !shown.has(hash))) {
      try {
        this.disk.video_remove(hash)
      } catch (error) {
        if (error instanceof AssertionError) throw error
      }
    }
  }
}

type Creation = {
  asked?: Asked
  kind: EventKind
  hash: string
  now_ms: number
  id: string
  request: EventRequest
  context: EventContext | null
}

function event_create({ kind, hash, now_ms, id, request, context, asked }: Creation): BoardEvent {
  const sketch = request.include_sketch !== false
  const text = request.text === undefined ? undefined : request_text_clean(request.text)
  const event: BoardEvent = {
    ...(request.request_id === undefined ? {} : { request_id: request.request_id }),
    ...(text === undefined ? {} : { text }),
    ...(context?.heard === undefined ? {} : {
      takes_heard: context.heard,
      ...(request.voice === undefined && { heard: context.heard }),
    }),
    ...(request.agent_sent && { agent_sent: true }),
    ...(context?.approval && { approval: context.approval }),
    ...(request.guest_name === undefined ? {} : { guest_name: request.guest_name }),
    ...(request.workflow === undefined ? {} : { workflow: request.workflow }),
    ...(request.held_for === undefined ? {} : { held_for: request.held_for }),
    ...(request.page === undefined ? {} : { page: request.page }),
    ...(request.page_name === undefined ? {} : { page_name: request.page_name }),
    ...(request.viewing_board === undefined ? {} : { viewing_board: request.viewing_board }),
    ...(request.viewing_board_name === undefined
      ? {}
      : { viewing_board_name: request.viewing_board_name }),
    ...(request.viewing_page === undefined ? {} : { viewing_page: request.viewing_page }),
    ...(request.viewing_page_name === undefined
      ? {}
      : { viewing_page_name: request.viewing_page_name }),
    ...(request.include_sketch === undefined ? {} : { include_sketch: request.include_sketch }),
    id,
    kind,
    sketch_hash: hash,
    created_at_ms: now_ms,
    state: 'queued',
    unpolled: true,
    ...(request.crop && { crop: request.crop }),
    ...(request.crops && { crops: request.crops }),
    ...(request.voice && { voice: request.voice }),
    ...(request.video && { video: request.video }),
    ...(request.selection && {
      selection: request.selection,
      selected_shapes: context?.selected_shapes,
    }),
    ...(context === null ? {} : { revision_sent: context.revision_sent }),
    ...(sketch && context?.shapes_count !== undefined
      ? { shapes_count: context.shapes_count }
      : {}),
    ...(asked && { asked }),
  }
  if (event.approval) {
    assert(event.guest_name !== undefined, 'only guest requests carry an approval')
    assert(event.request_id !== undefined, 'an approval is saved with its retry key')
  }

  assert(event.include_sketch !== false || event.shapes_count === undefined, 'no sketch, no count')
  assert(event.text === text, 'the words are kept exactly')
  return event
}

function journal_payload(
  next: readonly BoardEvent[],
  crops: ReadonlyMap<string, string>,
  log: MessageLog,
  watermark: number,
  answers_count: number,
  changes_count: number,
  future: readonly string[],
): { state: JournalState; encoded: Uint8Array } {
  assert(retired_keys_valid(future), 'retired keys are replay keys')
  assert(retired_keys_valid(log.retired_keys), 'retired chat keys are replay keys')
  const state: JournalState = {
    events: next,
    crops,
    messages: log.messages,
    chat_retired_through_ms: log.messages.length > 0 ? log.retired_through_ms : null,
    meta: {
      retired_through_ms: watermark,
      answers_count,
      changes_count,
      ...(future.length > 0 && { retired_keys: future }),
      ...(log.retired_keys.length > 0 && { chat_retired_keys: log.retired_keys }),
    },
  }
  const payload = new TextEncoder().encode(JSON.stringify(journal_assemble(state)))
  assert(payload.length <= event_journal_bytes_max - 1024, 'the complete journal fits')
  return { state, encoded: envelope_encode({ kind: 'events', label: '-', payload }) }
}

function messages_read(value: unknown, future: unknown, clean: MemberClean): MessageLog {
  if (!retired_keys_valid(future)) throw new StorageError('Invalid agent chat journal.')
  if (value === undefined) return empty_log

  const log = value as Partial<MessageLog> | null
  const messages = log?.messages
  const watermark = log?.retired_through_ms

  if (
    !Array.isArray(messages) ||
    !messages.length ||
    messages.length > agent_messages_max ||
    watermark === undefined ||
    !count_valid(watermark, -1)
  ) {
    throw new StorageError('Invalid agent chat journal.')
  }

  let previous = 0
  const keys = new Set<string>()
  const saved = messages.map((message) => message_stored_clean(message, clean) as StoredMessage)

  for (const message of saved) {
    const key = message?.key

    if (
      !agent_message_valid(message) ||
      Object.keys(message).length !== (message.author ? 5 : 4) ||
      message.answer_seq <= previous ||
      typeof key !== 'string' ||
      !request_id_pattern.test(key) ||
      keys.has(`${message.author?.id ?? 'initial'}:${key}`)
    ) {
      throw new StorageError('Invalid saved agent message.')
    }

    previous = message.answer_seq
    keys.add(`${message.author?.id ?? 'initial'}:${key}`)
  }

  assert(keys.size === saved.length, 'each saved send has one replay key')
  return { messages: saved, retired_through_ms: watermark, retired_keys: future }
}

function counts_empty(): Counts {
  return { retired_through_ms: -1, retired_keys: [], answers_count: 0, changes_count: 0 }
}

function counts_read(items: unknown): Counts {
  if (!items || typeof items !== 'object' || !('events' in items)) {
    throw new StorageError('Event journal is malformed.')
  }

  const saved = items as Partial<Record<keyof Counts, unknown>>
  const retired = saved.retired_through_ms
  const answers = saved.answers_count ?? 0
  const changes = saved.changes_count ?? 0
  const future = (items as { retired_keys?: unknown }).retired_keys ?? []

  if (
    retired === undefined ||
    !count_valid(retired, -1) ||
    !retired_keys_valid(future)
  ) {
    throw new StorageError('Invalid replay watermark.')
  }

  for (const count of [answers, changes]) {
    if (count === undefined || !count_valid(count, 0)) {
      throw new StorageError('Invalid journal counter.')
    }
  }

  const counts = {
    retired_through_ms: retired as number,
    retired_keys: future,
    answers_count: answers as number,
    changes_count: changes as number,
  }
  assert(counts.retired_through_ms >= -1, 'the watermark is a time or none')
  assert(counts.answers_count >= 0 && counts.changes_count >= 0, 'counters count from zero')
  return counts
}

const saved_marks_clean = (value: string): string => {
  const clean = request_text_clean(value).replace(/\p{Cs}/gu, '')
  assert(!/\p{Cs}/u.test(clean), 'a saved word loses half a sign')
  return clean
}

const saved_page_marks_clean = (value: string): string =>
  value.replace(/[\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]/gu, '')

function event_fields_saved(cleaned: BoardEvent, event: BoardEvent): void {
  if (event.viewing_board !== undefined && typeof event.viewing_board_name === 'string') {
    const name = saved_name(event.viewing_board_name, 120)
    if (name !== event.viewing_board_name) {
      if (name === null || name === '') delete cleaned.viewing_board_name
      else cleaned.viewing_board_name = name
    }
  }

  for (const [parent, key] of [
    [event.page, 'page_name'],
    [event.viewing_page, 'viewing_page_name'],
  ] as const) {
    const value = event[key]
    if (parent === undefined || typeof value !== 'string') continue
    const name = page_name_clean(saved_page_marks_clean(value))
    if (name === value) continue
    if (name === null) delete cleaned[key]
    else cleaned[key] = name
  }

  assert(
    cleaned.viewing_board_name === undefined ||
      cleaned.viewing_board_name === event.viewing_board_name ||
      board_name_clean(cleaned.viewing_board_name, 120) === cleaned.viewing_board_name,
    'a saved viewing name is clean',
  )
  assert(
    cleaned.page_name === undefined ||
      cleaned.page_name === event.page_name ||
      page_name_clean(cleaned.page_name) === cleaned.page_name,
    'a saved page name is clean',
  )

  const question = event.question
  if (!question || typeof question !== 'object' || Array.isArray(question)) return
  const q = question as Record<string, unknown>
  const word = (value: unknown) =>
    typeof value === 'string'
      ? saved_marks_clean(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
      : value
  const text = word(q.text)
  const detail = word(q.detail)
  const folder = word(q.folder)
  const raw_choices = Array.isArray(q.choices) ? (q.choices as unknown[]) : null
  const choices = raw_choices === null ? q.choices : raw_choices.map(word)
  const choices_changed =
    raw_choices !== null &&
    (choices as unknown[]).some((choice, index) => choice !== raw_choices[index])
  if (text === q.text && detail === q.detail && folder === q.folder && !choices_changed) return

  const next = {
    ...q,
    text,
    choices,
    ...(detail === undefined ? {} : { detail }),
    ...(folder === undefined ? {} : { folder }),
  }
  if (question_valid(next)) cleaned.question = next
  else delete cleaned.question
  assert(
    cleaned.question === undefined || question_valid(cleaned.question),
    'a repaired question is whole',
  )
}

function event_words_cleaned(cleaned: BoardEvent, event: BoardEvent): void {
  if (typeof event.message === 'string') {
    const message = request_text_clean(event.message)
    if (message !== event.message) {
      cleaned.message = message.trim() === '' ? '(hidden text removed)' : message
    }
  }

  if (typeof event.draft === 'string') {
    const draft = request_text_clean(event.draft)
    if (draft !== event.draft) {
      if (draft.trim() === '') delete cleaned.draft
      else cleaned.draft = draft
    }
  }

  const steps_kept = (value: unknown): readonly WorkStep[] | undefined => {
    if (!Array.isArray(value)) return value as readonly WorkStep[] | undefined
    const whole = value.every(
      (step) =>
        step !== null && typeof step === 'object' && typeof (step as WorkStep).text === 'string',
    )
    if (!whole) return value as readonly WorkStep[]
    const steps = value.map((step) => {
      const text = (step as WorkStep).text
      const clean = request_text_clean(text)
      return clean === text ? step : { ...step, text: clean }
    })
    if (steps.every((step, index) => step === (value as readonly WorkStep[])[index])) {
      return value as readonly WorkStep[]
    }
    return steps.every((step) => (step as WorkStep).text.trim() !== '')
      ? (steps as readonly WorkStep[])
      : undefined
  }

  if (event.said !== undefined) {
    const said = steps_kept(event.said)
    if (said === undefined) delete cleaned.said
    else cleaned.said = said
  }

  if (event.steps !== undefined) {
    const steps = steps_kept(event.steps)
    if (steps === undefined) delete cleaned.steps
    else cleaned.steps = steps
  }
}

const text_damaged = /[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/u

function event_shapes_cleaned(cleaned: BoardEvent, event: BoardEvent): void {
  if (event.approval === undefined) return

  const shapes = event.selected_shapes
  if (
    !Array.isArray(shapes) ||
    event.selection === undefined ||
    event.sketch_hash !== event.selection.hash ||
    !selection_delivery_valid(event.selection, shapes, event.include_sketch) ||
    !shapes.every((shape) =>
      shape !== null && typeof shape === 'object' &&
      (shape as DocumentRecord).typeName === 'shape')
  ) return

  const sanitized = shapes.map((shape) =>
    shape_sanitized(plain_json_clean(shape as DocumentRecord) as DocumentRecord))
  const hash = document_hash(sanitized)
  if (hash === event.selection.hash) return

  const selection = { ...event.selection, hash }
  assert(
    selection_delivery_valid(selection, sanitized, event.include_sketch),
    'cleaned shapes match their selection',
  )
  cleaned.selected_shapes = sanitized
  cleaned.selection = selection
  cleaned.sketch_hash = hash
}

function event_stored_clean(value: unknown, clean: MemberClean): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value

  const event = value as BoardEvent
  const cleaned = { ...event }
  event_fields_saved(cleaned, event)

  if (typeof event.text === 'string') {
    const text = request_text_clean(event.text)
    if (text !== event.text) {
      const kept = text.trim() !== '' || !text_damaged.test(event.text)
      cleaned.text = kept ? (text.trim() === '' ? '(hidden text removed)' : text) : event.text
    }
  }

  if (typeof event.heard === 'string') {
    const heard = request_text_clean(event.heard)
    if (heard !== event.heard) {
      if (heard.trim() === '') delete cleaned.heard
      else cleaned.heard = heard
    }
  }

  if (cleaned.heard === undefined) delete cleaned.heard_recording

  if (typeof event.takes_heard === 'string') {
    const heard = request_text_clean(event.takes_heard)
    if (heard !== event.takes_heard) {
      if (heard.trim() === '') delete cleaned.takes_heard
      else cleaned.takes_heard = heard
    }
  }

  event_words_cleaned(cleaned, event)

  if (
    cleaned.takes_heard === undefined &&
    event.voice === undefined &&
    typeof cleaned.heard === 'string' &&
    takes_named(event.text).length > 0
  ) {
    cleaned.takes_heard = cleaned.heard
  }

  const title = typeof event.title === 'string' ? title_saved(event.title) : undefined
  if (title === null) delete cleaned.title
  else if (title !== undefined) cleaned.title = title

  const workflow = event.workflow
  if (typeof workflow?.name === 'string') {
    const name = saved_marks_clean(workflow.name)
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    const repaired = { id: workflow.id, name }
    if (name.trim() === '' || !workflow_mark_valid(repaired)) repaired.name = 'Workflow'
    cleaned.workflow = repaired
    assert(repaired.id === workflow.id, 'cleaning keeps the workflow id')
  }

  event_shapes_cleaned(cleaned, event)
  assert(cleaned.created_at_ms === event.created_at_ms, 'cleaning keeps the event time')
  assert(cleaned.request_id === event.request_id, 'cleaning keeps the replay key')
  return event_names_clean(cleaned, clean)
}

const saved_name = (value: unknown, length_max: number): string | null => {
  const saved = board_name_saved(value, length_max)
  if (saved !== null) return saved
  const clean = board_name_clean(value, length_max)
  assert(clean === null || clean.length <= length_max, 'a repaired name is bounded')
  return clean
}

type MemberClean = {
  readonly owned: boolean
  readonly known: boolean
  readonly labels: Map<string, string>
  readonly used: Set<string>
  readonly minted: Map<string, string>
  readonly raw_labels: Map<string, string>
}

type MemberRaw = {
  readonly id: string
  readonly raw: string
}

function member_placeholder(used: ReadonlySet<string>): string {
  let count = 1
  let candidate = 'Member'
  while (used.has(board_name_key(candidate))) {
    count += 1
    assert(count <= used.size + 1, 'a journal has an unused member label')
    candidate = `Member ${count}`
  }
  assert(!used.has(board_name_key(candidate)), 'a placeholder is an unused label')
  return candidate
}

const member_label_used = (value: unknown, used: Set<string>): void => {
  const label = (value as { label?: unknown } | null | undefined)?.label
  if (typeof label !== 'string') return
  used.add(board_name_key(label))
  const clean = board_name_clean(label, 64)
  if (clean !== null) used.add(board_name_key(clean))
}

const event_members = (value: unknown): readonly unknown[] => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const event = value as Record<string, unknown>
  const asked = event.asked as Record<string, unknown> | null | undefined
  const approval = event.approval as Record<string, unknown> | null | undefined
  return [event.claim, event.held_for, asked?.by, asked?.to, approval?.target]
}

const event_members_used = (value: unknown, used: Set<string>): void => {
  for (const member of event_members(value)) member_label_used(member, used)
}

function member_raw_placements(events: unknown, chat: unknown): MemberRaw[] {
  const found: MemberRaw[] = []
  const note = (value: unknown) => {
    const member = value as Partial<BoardMember> | null
    if (!member || typeof member !== 'object' || Array.isArray(member)) return
    if (!member_id_valid(member.id)) return
    found.push({ id: member.id, raw: typeof member.label === 'string' ? member.label : '' })
  }
  if (Array.isArray(events)) {
    for (const event of events) for (const value of event_members(event)) note(value)
  }
  const messages = (chat as { messages?: unknown } | null | undefined)?.messages
  if (Array.isArray(messages)) {
    for (const message of messages) {
      note((message as { author?: unknown } | null | undefined)?.author)
    }
  }
  return found
}

const member_raw_label = (raw: string): string | null => {
  const saved = saved_name(raw, 64)
  return saved !== null && saved.length > 0 ? saved : null
}

function member_names_assigned(
  members: readonly BoardMember[] | undefined,
  placements: readonly MemberRaw[],
  owned: boolean,
  known: boolean,
  used: Set<string>,
): { minted: Map<string, string>; raw: Map<string, string> } {
  const minted = new Map<string, string>()
  const raw_labels = new Map<string, string>()
  const roster = new Set((members ?? []).map((member) => member.id))
  const groups = new Map<string, { label: string; by_raw: Map<string, string[]> }>()
  const group = (label: string, raw_label: string, id: string) => {
    const key = board_label_key(label)
    let found = groups.get(key)
    if (found === undefined) {
      found = { label, by_raw: new Map<string, string[]>() }
      groups.set(key, found)
    }
    const ids = found.by_raw.get(raw_label)
    if (ids === undefined) found.by_raw.set(raw_label, [id])
    else ids.push(id)
  }
  for (const member of members ?? []) {
    raw_labels.set(member.label, member.label)
    group(member.label, member.label, member.id)
  }
  const first = new Map<string, MemberRaw>()
  for (const placement of placements) {
    if (roster.has(placement.id) || placement.id === initial_member.id) continue
    if (!first.has(placement.id)) first.set(placement.id, placement)
  }
  for (const [id, placement] of first) {
    const label = member_raw_label(placement.raw)
    if (label === null) continue
    const reserved = id !== initial_member.id &&
      board_label_key(label) === board_label_key(initial_member.label) &&
      (owned || (!known && placement.raw !== initial_member.label))
    if (reserved) continue
    group(label, placement.raw, id)
  }
  for (const { label, by_raw } of groups.values()) {
    const owner = by_raw.has(label) ? label : (by_raw.keys().next().value as string)
    for (const [raw_label, ids] of by_raw) {
      const kept = raw_label === owner ? label : member_placeholder(used)
      used.add(board_name_key(kept))
      raw_labels.set(raw_label, kept)
      if (raw_label !== owner) for (const id of ids) minted.set(id, kept)
    }
  }
  assert(minted.size <= first.size, 'only a named member is minted')
  assert(raw_labels.size <= placements.length + (members?.length ?? 0), 'names stay bounded')
  return { minted, raw: raw_labels }
}

function member_clean_open(
  members: readonly BoardMember[] | undefined,
  events: unknown,
  chat: unknown,
): MemberClean {
  const labels = new Map<string, string>()
  const used = new Set<string>()
  const roster_count = members?.length ?? 0
  if (members) {
    for (const member of members) {
      assert(member_valid(member), 'a roster member is whole')
      labels.set(member.id, member.label)
      used.add(board_name_key(member.label))
    }
  }
  if (labels.has(initial_member.id)) used.add(board_name_key(initial_member.label))
  const events_count = Array.isArray(events) ? events.length : 0
  if (Array.isArray(events)) for (const event of events) event_members_used(event, used)
  const messages = (chat as { messages?: unknown } | null | undefined)?.messages
  if (Array.isArray(messages)) {
    for (const message of messages) {
      member_label_used((message as { author?: unknown } | null | undefined)?.author, used)
    }
  }
  const messages_count = Array.isArray(messages) ? messages.length : 0
  assert(
    used.size <= 3 * roster_count + 15 * events_count + 3 * messages_count + 64,
    'a journal uses bounded names',
  )
  const owned = labels.has(initial_member.id)
  const known = members !== undefined
  const placements = member_raw_placements(events, chat)
  const { minted, raw } = member_names_assigned(members, placements, owned, known, used)
  assert(raw.size <= placements.length + roster_count, 'resolved names stay bounded')
  return { owned, known, labels, used, minted, raw_labels: raw }
}

function member_kept(value: unknown, clean: MemberClean): BoardMember | null {
  const member = value as Partial<BoardMember> | null
  if (!member || typeof member !== 'object' || Array.isArray(member)) return null
  if (!member_id_valid(member.id)) return null
  const raw_label = typeof member.label === 'string' ? member.label : ''
  const raw_chat = typeof member.chat === 'string' ? member.chat : undefined
  const placeholder = (): string =>
    member.id === initial_member.id ? initial_member.label : member_placeholder(clean.used)
  const saved = member_saved(value, placeholder)
  let label = saved?.label
  let chat = saved?.chat
  if (!saved) {
    const saved_label = saved_name(member.label, 64)
    label = saved_label !== null && saved_label.length > 0 ? saved_label : placeholder()
    const saved_chat = saved_name(member.chat, 64)
    chat = saved_chat !== null && saved_chat.length > 0 ? saved_chat : undefined
  }
  if (raw_chat !== undefined && !member_id_valid(raw_chat)) {
    const mapped = clean.raw_labels.get(raw_chat)
    if (mapped !== undefined) chat = mapped
  }
  const known = clean.labels.get(member.id)
  label = known ?? label
  assert(label !== undefined, 'a member has a label')
  const reserved = member.id !== initial_member.id &&
    board_label_key(label) === board_label_key(initial_member.label) &&
    (clean.owned || (!clean.known && raw_label !== initial_member.label))
  if (known === undefined && reserved) {
    if (chat !== undefined) clean.used.add(board_name_key(chat))
    label = member.id === initial_member.id ? initial_member.label : member_placeholder(clean.used)
  }
  if (known === undefined) {
    const minted = clean.minted.get(member.id)
    if (minted !== undefined) {
      assert(!reserved, 'a minted name is not reserved')
      label = minted
    }
  }
  const carried = chat !== undefined && chat !== label && chat !== member.id ? chat : undefined
  const read: BoardMember =
    carried === undefined ? { id: member.id, label } : { id: member.id, label, chat: carried }
  clean.labels.set(member.id, label)
  clean.used.add(board_name_key(label))
  assert(read.id === member.id, 'cleaning keeps the member id')
  assert(member_valid(read), 'a repaired member is whole')
  return read
}

function event_names_clean(event: BoardEvent, clean: MemberClean): BoardEvent {
  const cleaned = { ...event }

  if (cleaned.claim !== undefined) {
    const claim = member_kept(cleaned.claim, clean)
    if (claim) cleaned.claim = claim
    else delete cleaned.claim
  }

  if (cleaned.held_for !== undefined) {
    const held = member_kept(cleaned.held_for, clean)
    if (held) cleaned.held_for = held
    else delete cleaned.held_for
  }

  if (cleaned.guest_name !== undefined) {
    const raw = typeof cleaned.guest_name === 'string'
      ? cleaned.guest_name.replace(/\p{Cs}/gu, '')
      : ''
    const guest = saved_name(raw, person_name_length_max)
    assert(guest === null || guest.length <= person_name_length_max, 'a saved guest is bounded')
    cleaned.guest_name = guest !== null && guest.length > 0 ? guest : 'Guest'
    assert(
      person_name_clean(cleaned.guest_name) === cleaned.guest_name,
      'a repaired guest is whole',
    )
  }

  if (cleaned.asked && typeof cleaned.asked === 'object') {
    const asked = cleaned.asked
    const by = member_kept(asked.by, clean)
    const to = member_kept(asked.to, clean)
    if (by && to) cleaned.asked = { ...asked, by, to }
    else delete cleaned.asked
  }

  if (cleaned.approval?.target) {
    const target = member_kept(cleaned.approval.target, clean)
    if (target) cleaned.approval = { ...cleaned.approval, target }
    else {
      const { target: _, ...approval } = cleaned.approval
      cleaned.approval = approval
    }
  }

  assert(cleaned.id === event.id, 'name cleaning keeps the request')
  return cleaned
}

function message_stored_clean(value: unknown, clean: MemberClean): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const message = value as StoredMessage
  const text = typeof message.text === 'string' ? request_text_clean(message.text) : message.text
  const kept: StoredMessage =
    text === message.text
      ? message
      : { ...message, text: text.trim() === '' ? '(hidden text removed)' : text }
  if (kept.author === undefined) return kept
  const author = member_kept(kept.author, clean)
  assert(author === null || author.id === kept.author.id, 'cleaning keeps the author id')
  if (author) return { ...kept, author }
  const { author: _, ...rest } = kept
  return rest
}

function turns_repaired(events: readonly BoardEvent[]): BoardEvent[] {
  const answered = new Set<string>()
  for (const event of events) {
    if (event.turn?.part === 'answer') answered.add(event.turn.id)
  }
  const repaired = events.map((event) => {
    const open = event.turn
    if (!open || open.part !== 'active' || !terminal(event.state)) return event
    const part: Turn['part'] = event.state === 'failed'
      ? 'stopped'
      : event.message === carried_message || answered.has(open.id) ? 'carried' : 'answer'
    if (part === 'answer') answered.add(open.id)
    return { ...event, turn: { id: open.id, part } }
  })
  assert(repaired.length === events.length, 'turn repair keeps every request')
  assert(repaired.every(event_valid), 'repaired turns fit their requests')
  return repaired
}

function events_read(items: unknown, legacy: boolean, clean: MemberClean): BoardEvent[] {
  if (!Array.isArray(items) || items.length > events_count_max) {
    throw new StorageError('Event journal is malformed.')
  }

  const stored = items.map((item) => event_stored_clean(item, clean))
  if (!stored.every(event_valid)) throw new StorageError('Event journal is malformed.')

  if (new Set(stored.map((item) => item.id)).size !== stored.length) {
    throw new StorageError('Duplicate event in journal.')
  }

  if (legacy && stored.some((e) => Object.keys(e).some((key) => !legacy_keys.has(key)))) {
    throw new StorageError('Legacy journal contains protocol 2 fields.')
  }

  const repaired = turns_repaired(stored)
  const events = legacy
    ? repaired.map((e) => ({ ...e, request_id: legacy_request_id(e) }))
    : repaired
  const drafts = events.flatMap((e) => e.approval ? [e.approval.draft] : [])
  if (new Set(drafts).size !== drafts.length) throw new StorageError('Duplicate guest approval.')

  const ids = events.flatMap((e) => (e.request_id ? [e.request_id] : []))

  if (new Set(ids).size !== ids.length) throw new StorageError('Duplicate request in journal.')

  assert(events.length === items.length, 'reading keeps every saved request')
  assert(!legacy || ids.length === events.length, 'an upgraded request has a replay key')

  for (const event of events) if (event.unpolled) delete event.claim

  return events
}

const legacy_keys = new Set(['id', 'kind', 'sketch_hash', 'created_at_ms', 'state', 'message'])

function legacy_request_id(event: BoardEvent): string {
  assert(event_valid(event), 'legacy receipt has already passed journal validation')
  const hash = createHash('sha256').update(event.id).digest('hex')
  const stamp = Math.min(event.created_at_ms, 2 ** 48 - 1)
    .toString(16)
    .padStart(12, '0')
  const id =
    `${stamp.slice(0, 8)}-${stamp.slice(8)}-7${hash.slice(0, 3)}-` +
    `8${hash.slice(3, 6)}-${hash.slice(6, 18)}`
  assert(request_id_pattern.test(id), 'legacy and new receipts use the same delivery schema')
  return id
}

function request_ms(id: string): number {
  assert(request_id_pattern.test(id), 'request carries a UUIDv7 timestamp')
  const stamp = parseInt(id.slice(0, 8) + id.slice(9, 13), 16)
  assert(Number.isSafeInteger(stamp) && stamp < 2 ** 48, 'logical retirement time is exact')
  return stamp
}

const count_valid = (value: unknown, minimum: number) =>
  value === undefined ||
  (Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) < count_max)

const message_stored_valid = (value: unknown) =>
  value === undefined ||
  (typeof value === 'string' &&
    (value.length <= message_length_max ? request_text_valid(value) : reply_text_valid(value)))

const ended_marks_valid = (e: BoardEvent) =>
  (e.canvas_page === undefined ||
    (request_page_valid(e.canvas_page) &&
      e.revision_sent !== undefined &&
      e.revision_answered !== undefined &&
      e.revision_answered > e.revision_sent)) &&
  (e.title === undefined || (terminal(e.state) && title_valid(e.title))) &&
  (e.checked_at_ms === undefined ||
    (terminal(e.state) && e.asked === undefined && count_valid(e.checked_at_ms, 0)))

const said_valid = (e: BoardEvent) =>
  e.said === undefined || (e.state !== 'queued' && work_said_valid(e.said))

const heard_valid = (e: BoardEvent) =>
  e.heard === undefined ||
  ((!!e.voice || takes_named(e.text).length > 0) &&
    request_text_valid(e.heard) &&
    e.heard.length > 0)

const takes_heard_valid = (e: BoardEvent) =>
  e.takes_heard === undefined ||
  (takes_named(e.text).length > 0 &&
    request_text_valid(e.takes_heard) &&
    e.takes_heard.length > 0)

const heard_recording_valid = (e: BoardEvent) =>
  e.heard_recording === undefined ||
  (e.heard_recording === true && e.heard !== undefined && e.voice !== undefined)

function delivery_fits(e: BoardEvent): boolean {
  if (!selection_delivery_valid(e.selection, e.selected_shapes, e.include_sketch)) return false
  if (e.request_id === undefined) return true

  const { kind, selection, request_id, text, include_sketch } = e
  const sketch_hash = include_sketch === false ? undefined : e.sketch_hash
  const meta = { kind, sketch_hash, selection, request_id, text, include_sketch }
  return Buffer.byteLength(JSON.stringify(meta)) <= request_size_bytes_max
}

function approval_valid(event: BoardEvent): boolean {
  const saved = event.approval
  if (saved === undefined) return true
  if (typeof saved !== 'object' || saved === null) return false
  const keys = Object.keys(saved)
  const target = saved.target
  return keys.length === (target === undefined ? 2 : 3) &&
    keys.every((key) => key === 'draft' || key === 'digest' || key === 'target') &&
    typeof saved.draft === 'string' && /^[a-f0-9-]{36}$/.test(saved.draft) &&
    typeof saved.digest === 'string' && /^[a-f0-9]{64}$/.test(saved.digest) &&
    (target === undefined || member_valid(target)) &&
    event.guest_name !== undefined && event.request_id !== undefined
}

function event_valid(value: unknown): value is BoardEvent {
  const e = value as BoardEvent | null
  return (
    !!e &&
    (e.claim === undefined || member_valid(e.claim)) &&
    (e.asked === undefined || asked_valid(e.asked, e)) &&
    Object.keys(e).every((key) => event_keys.has(key)) &&
    typeof e.id === 'string' &&
    /^[0-9a-f-]{36}$/.test(e.id) &&
    event_kinds_stored.includes(e.kind) &&
    event_states.includes(e.state) &&
    (e.unpolled === undefined || (e.unpolled === true && e.state === 'queued')) &&
    (e.interrupted === undefined ||
      (e.interrupted === true &&
        e.state === 'failed' &&
        e.message === undefined &&
        e.answer_seq === undefined &&
        e.answered_at_ms === undefined &&
        e.revision_answered === undefined)) &&
    stopped_valid(e) &&
    (e.question === undefined || (!terminal(e.state) && question_valid(e.question))) &&
    heard_valid(e) && takes_heard_valid(e) && heard_recording_valid(e) && said_valid(e) &&
    (e.steps === undefined || (e.state !== 'queued' && work_steps_valid(e.steps))) &&
    (e.draft === undefined ||
      (e.state === 'working' && reply_text_valid(e.draft) && e.draft.length > 0)) &&
    typeof e.sketch_hash === 'string' &&
    document_hash_pattern.test(e.sketch_hash) &&
    Number.isSafeInteger(e.created_at_ms) &&
    e.created_at_ms >= 0 &&
    (e.request_id === undefined ||
      (typeof e.request_id === 'string' && request_id_pattern.test(e.request_id))) &&
    (e.agent_sent === undefined || e.agent_sent === true) &&
    (e.text === undefined ||
      (e.request_id !== undefined && request_text_valid(e.text) && e.text.length > 0)) &&
    (e.turn === undefined || turn_valid(e.turn)) &&
    approval_valid(e) &&
    (e.guest_name === undefined || person_name_clean(e.guest_name) === e.guest_name) &&
    (e.workflow === undefined || (workflow_mark_valid(e.workflow) && !e.guest_name)) &&
    (e.held_for === undefined || (member_valid(e.held_for) && !!e.workflow && !e.asked)) &&
    (e.include_sketch === undefined ||
      (typeof e.include_sketch === 'boolean' && e.request_id !== undefined)) &&
    (!e.selection || (e.kind === 'sketch_notify' && e.sketch_hash === e.selection.hash)) &&
    event_request_complete(e) &&
    (!e.crop ||
      (e.kind === 'sketch_notify' &&
        (e.voice !== undefined || e.video !== undefined || e.selection !== undefined ||
          e.sketch_hash === e.crop.sha256.slice(0, 16)))) &&
    (!e.voice || (e.kind === 'sketch_notify' && e.sketch_hash === e.voice.sha256.slice(0, 16))) &&
    (!e.video ||
      (e.kind === 'sketch_notify' &&
        (e.voice !== undefined || e.sketch_hash === e.video.sha256.slice(0, 16)))) &&
    delivery_fits(e) &&
    message_stored_valid(e.message) &&
    count_valid(e.shapes_count, 0) &&
    count_valid(e.revision_sent, 0) &&
    count_valid(e.revision_answered, 0) &&
    count_valid(e.prior_answers, 0) &&
    count_valid(e.answer_seq, 1) &&
    count_valid(e.answered_at_ms, 0) &&
    (e.answer_seq === undefined || terminal(e.state)) &&
    (e.answered_at_ms === undefined || terminal(e.state)) &&
    (e.revision_answered === undefined || terminal(e.state)) && ended_marks_valid(e)
  )
}

function stopped_valid(e: BoardEvent): boolean {
  assert(stopped_message.length <= message_length_max, 'a stop is said in a status line')
  return (
    e.stopped === undefined ||
    (e.stopped === true &&
      e.state === 'failed' &&
      e.interrupted === undefined &&
      e.message === stopped_message &&
      e.answer_seq === undefined &&
      e.draft === undefined)
  )
}

function asked_valid(asked: Asked, event: BoardEvent): boolean {
  const board = asked.board
  return (
    member_valid(asked.by) &&
    member_valid(asked.to) &&
    (board === undefined
      ? asked.by.id !== asked.to.id && Object.keys(asked).length === 3
      : typeof board === 'string' &&
        board_id_pattern.test(board) &&
        Object.keys(asked).length === 4) &&
    Number.isSafeInteger(asked.hops) &&
    asked.hops >= 1 &&
    asked.hops <= asked_hops_max &&
    event.include_sketch === false &&
    event.text !== undefined &&
    !event.crop &&
    !event.voice &&
    !event.video &&
    !event.selection
  )
}

export function chat_pictures(
  events: readonly Pick<BoardEvent, 'message' | 'draft' | 'text' | 'said'>[],
  messages: readonly Pick<AgentMessage, 'text'>[],
): Set<string> {
  const words = events.flatMap(({ message, draft, text, said }) => [
    message ?? '',
    draft ?? '',
    text ?? '',
    ...(said ?? []).map((step) => step.text),
  ])
  const read = events.reduce((count, { said }) => count + 3 + (said?.length ?? 0), 0)
  assert(words.length === read, 'each request is read')
  const all = [...words, ...messages.map(({ text }) => text)]
  assert(all.every((one) => typeof one === 'string'), 'the chat is words')
  return new Set(all.flatMap(drawn_pictures))
}

function pictures_named(request: Pick<BoardEvent, 'crop' | 'crops'>): string {
  const names = event_pictures(request).map((crop) => crop.sha256)
  assert(names.length <= pictures_count_max, 'a message carries a few pictures')
  assert(names.every((name) => name.length === 64), 'a picture is named by its sha256')
  return names.join(' ')
}

function steps_after(prior: BoardEvent, said: string | undefined, now_ms: number | undefined) {
  if (said === undefined || said === '' || now_ms === undefined) return prior.steps

  const steps = work_steps_added(prior.steps, said, now_ms)
  assert(steps.at(-1)?.text === said, 'the newest step is what was just said')
  assert(steps.length <= (prior.steps?.length ?? 0) + 1, 'one telling adds one step')
  return steps
}
