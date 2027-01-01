import { createHash, randomUUID } from 'node:crypto'
import { time_real, type Time } from '../shared/time'
import { assert } from '../shared/assert'
import { member_label_valid, member_valid, type BoardMember } from '../shared/board_member'
import { board_name_saved } from '../shared/board_session'
import { script_key } from '../shared/board_script'
import {
  guest_chat_messages_max,
  guest_draft_shapes_max,
  guest_drafts_max,
  guest_message_length_max,
  guest_meta_key,
  person_name_clean,
  plain_json_clean,
  shape_guest_stamp,
  shape_texts_extract,
  unplain_pattern,
  type GuestDraftView,
  type PeopleMessage,
} from '../shared/multiplayer'
import type { DocumentRecord } from '../shared/document_hash'
import { request_id_pattern } from '../shared/whiteboard'
import { state_file_read, state_file_write, type StateFile } from './state_file'
import type { Disk } from './storage'

export type FrozenDraft = GuestDraftView & {
  readonly shapes: readonly DocumentRecord[]
  readonly legacy_bundle_hash?: string
}

type SpentAsk = { readonly guest_id: string; readonly request_id: string }
const spent_asks_max = guest_drafts_max * 2 * 64

type MessageEntry = { readonly message: PeopleMessage; readonly order: number }
type MultiplayerState = {
  readonly messages: readonly MessageEntry[]
  readonly drafts: readonly FrozenDraft[]
  readonly changes: number
  readonly order_epoch?: string
  readonly spent_asks?: readonly SpentAsk[]
}

const order_epochs = new WeakMap<Time, string>()

function order_epoch_of(time: Time): string {
  const known = order_epochs.get(time)
  if (known !== undefined) {
    assert(known.length > 0, 'a known order epoch is named')
    return known
  }
  const epoch = randomUUID()
  assert(epoch.length > 0, 'a new order epoch is named')
  order_epochs.set(time, epoch)
  return epoch
}

const visible_flag_pattern = new RegExp(
  '(?:\\u{1f3f4}\\u{e0067}\\u{e0062}\\u{e0065}\\u{e006e}\\u{e0067}\\u{e007f}' +
    '|\\u{1f3f4}\\u{e0067}\\u{e0062}\\u{e0073}\\u{e0063}\\u{e0074}\\u{e007f}' +
    '|\\u{1f3f4}\\u{e0067}\\u{e0062}\\u{e0077}\\u{e006c}\\u{e0073}\\u{e007f})',
  'gu',
)
const direction_mark_pattern = /[\u200e\u200f]/gu
const rtl_script_pattern = /[\p{Script=Arabic}\p{Script=Hebrew}]/u

const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0
const count_ok = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0
const shape_valid = (value: unknown): boolean => {
  const shape = value as Partial<DocumentRecord> | null
  return shape !== null && typeof shape === 'object' &&
    shape.typeName === 'shape' && nonempty(shape.id)
}

function message_entry_valid(value: unknown): value is MessageEntry {
  const entry = value as Partial<MessageEntry> | null
  const message = entry?.message as Partial<PeopleMessage> | null | undefined
  assert(guest_chat_messages_max > 0, 'chat length is bounded')
  if (entry === null || typeof entry !== 'object' || !message ||
      typeof message !== 'object') return false
  return count_ok(entry.order) && nonempty(message.id) &&
    (message.author_kind === 'owner' || message.author_kind === 'guest') &&
    (message.author_id === null || nonempty(message.author_id)) &&
    nonempty(message.author_name) && people_words_valid(message.text, message.author_kind) &&
    count_ok(message.created_at_ms)
}

function draft_valid(value: unknown): value is FrozenDraft {
  const draft = value as Partial<FrozenDraft> | null
  assert(guest_drafts_max > 0, 'draft history is bounded')
  if (draft === null || typeof draft !== 'object' ||
      (draft.state !== 'pending' && draft.state !== 'dismissed')) return false
  const { id, guest_id, guest_name, agent, target, text, shapes, shape_ids, shape_count } = draft
  const { extracted_texts, bundle_hash, created_at_ms, request_id, legacy_bundle_hash } = draft
  if (!Array.isArray(shapes) || shapes.length > guest_draft_shapes_max ||
      !Array.isArray(shape_ids) || shape_ids.length !== shapes.length ||
      shape_count !== shapes.length || !shapes.every(shape_valid) ||
      !shape_ids.every((one, at) => one === (shapes[at] as DocumentRecord).id)) return false
  if (!plain_words_valid(text) || !plain_words_valid(bundle_hash) || !count_ok(created_at_ms) ||
      !nonempty(id) || !nonempty(guest_id) || !nonempty(guest_name)) return false
  if (legacy_bundle_hash !== undefined && !plain_words_valid(legacy_bundle_hash)) return false
  if (agent !== null && !(typeof agent === 'string' &&
      member_label_valid(agent) && plain_words_valid(agent))) return false
  if (target !== undefined && target !== null && !(typeof target === 'string' &&
      member_label_valid(target) && plain_words_valid(target))) return false
  if (request_id !== undefined && request_id !== null &&
      !request_id_pattern.test(request_id)) return false
  return Array.isArray(extracted_texts) && extracted_texts.every((line) =>
    typeof line === 'string' && line.length > 0 && !unplain_pattern.test(line))
}

function state_valid(value: unknown): value is MultiplayerState {
  const state = value as Partial<MultiplayerState> | null
  assert(guest_chat_messages_max > 0, 'chat length is bounded')
  assert(guest_drafts_max > 0, 'draft history is bounded')
  if (state === null || typeof state !== 'object' || !count_ok(state.changes) ||
      (state.order_epoch !== undefined && !nonempty(state.order_epoch)) ||
      !Array.isArray(state.messages) || state.messages.length > guest_chat_messages_max ||
      !Array.isArray(state.drafts) || state.drafts.length > guest_drafts_max * 2 ||
      !state.messages.every(message_entry_valid) || !state.drafts.every(draft_valid)) {
    return false
  }
  if (state.messages.some((entry, at) =>
      at > 0 && entry.order < state.messages![at - 1]!.order)) return false
  if (state.spent_asks !== undefined && (!Array.isArray(state.spent_asks) ||
      state.spent_asks.length > spent_asks_max || !state.spent_asks.every((one) =>
        one !== null && typeof one === 'object' && nonempty(one.guest_id) &&
        nonempty(one.request_id) && request_id_pattern.test(one.request_id)))) return false
  return state.drafts.filter((draft) => draft.state === 'pending').length <= guest_drafts_max
}

const legacy_unplain_pattern = new RegExp(unplain_pattern.source, 'gu')
const hidden_text_removed = 'Hidden text removed.'

const legacy_signs_removed = (value: string): string =>
  value.replace(legacy_unplain_pattern, '')

const name_signs_removed = (value: string): string =>
  value.replace(/[\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]/gu, '')

const name_control_pattern = /[\0-\x08\x0b-\x1f\x7f-\x9f]/u

const plain_words_ok = (value: unknown): boolean => plain_words_valid(value)
const people_words_ok = (value: unknown, author_kind: 'owner' | 'guest'): boolean =>
  people_words_valid(value, author_kind)

const saved_agent = (value: unknown): unknown => {
  if (typeof value !== 'string') return value
  const saved = board_name_saved(name_signs_removed(value), 64)
  return saved !== null && member_label_valid(saved) && plain_words_valid(saved) ? saved : null
}

const saved_name = (value: unknown, fallback: string): unknown => {
  if (typeof value !== 'string') return value
  const plain = name_signs_removed(value)
  if (name_control_pattern.test(plain)) return fallback
  if (plain.trim().length > 0) return plain
  return plain !== value ? fallback : value
}

const saved_words = (value: unknown): unknown => {
  if (plain_words_ok(value)) return value
  if (typeof value !== 'string') return value
  const plain = legacy_signs_removed(value)
  if (plain_words_ok(plain)) return plain
  return plain.trim().length > 0 ? plain : hidden_text_removed
}

const saved_extracted_texts = (value: unknown): unknown => {
  if (!Array.isArray(value)) return value
  return value.flatMap((line) => {
    if (typeof line !== 'string') return [line]
    const plain = legacy_signs_removed(line)
    return plain.length === 0 && line.length > 0 ? [] : [plain]
  })
}

const saved_message_text = (value: unknown, author_kind: unknown): unknown => {
  if (author_kind !== 'owner' && author_kind !== 'guest') return value
  if (people_words_ok(value, author_kind)) return value
  if (typeof value !== 'string') return value
  const marks_kept = author_kind === 'owner' || rtl_script_pattern.test(value)
  const keep = visible_flag_pattern.source + (marks_kept ? '|[\u200e\u200f]' : '')
  const cleaned = value.replace(
    new RegExp(`(${keep})|${unplain_pattern.source}`, 'gu'),
    (whole: string, kept: string | undefined) => (kept === undefined ? '' : whole),
  )
  if (people_words_ok(cleaned, author_kind)) return cleaned
  return hidden_text_removed
}

const shape_nodes_steps_max = 1 << 24

function shape_has_unplain(value: unknown): boolean {
  assert(shape_nodes_steps_max > 0, 'the shape walk is bounded')
  const pending: unknown[] = [value]
  for (let at = 0; at < pending.length; at += 1) {
    if (at === shape_nodes_steps_max) return true
    const item = pending[at]
    if (typeof item === 'string' && unplain_pattern.test(item)) return true
    if (item === null || typeof item !== 'object') continue
    const keys = Object.keys(item)
    if (keys.some((key) => unplain_pattern.test(key))) return true
    for (const key of keys) pending.push((item as Record<string, unknown>)[key])
  }
  assert(pending.length <= shape_nodes_steps_max, 'a shape is walked within the bound')
  return false
}

const draft_saved = (value: unknown): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const draft = value as Partial<FrozenDraft>
  const agent = saved_agent(draft.agent)
  const target = saved_agent(draft.target)
  const guest_name = saved_name(draft.guest_name, 'Guest')
  const text = saved_words(draft.text)
  const saved = {
    ...draft,
    agent,
    target,
    guest_name,
    text,
    extracted_texts: saved_extracted_texts(draft.extracted_texts),
  }
  if (!Array.isArray(draft.shapes) || draft.shapes.length > guest_draft_shapes_max ||
      !draft.shapes.every((shape) =>
        shape !== null && typeof shape === 'object' && typeof shape.id === 'string')) return saved

  const unique = [...new Map(draft.shapes.map((shape) => [shape.id, shape])).values()]
  const shapes: DocumentRecord[] = []
  const lines: string[] = []
  const seen = new Set<string>()
  for (const shape of unique) {
    if (!shape_valid(shape)) continue
    const raw = shape as DocumentRecord
    const clean = shape_sanitized(plain_json_clean(raw) as DocumentRecord)
    if (!shape_valid(clean)) continue
    const after = shape_texts_extract(clean)
    if (after === null) continue
    const before = shape_texts_extract(raw) ?? []
    shapes.push(clean)
    const collected = saved_extracted_texts([...before, ...after])
    if (!Array.isArray(collected)) continue
    for (const line of collected) {
      if (typeof line === 'string' && !seen.has(line)) {
        seen.add(line)
        lines.push(line)
      }
    }
  }
  const extracted_texts = draft.shapes.length > 0 ? lines : saved.extracted_texts
  const prior = draft.bundle_hash
  const hash = plain_words_valid(text) && (agent === null || plain_words_valid(agent)) &&
    shapes.length <= guest_draft_shapes_max && shapes.every(shape_valid)
      ? draft_bundle_hash(text, agent as string | null, shapes)
      : prior
  const legacy = draft.legacy_bundle_hash ?? (typeof prior === 'string' &&
    prior !== hash && plain_words_valid(prior) ? prior : undefined)
  return {
    ...saved,
    shapes,
    shape_ids: shapes.map((shape) => shape.id),
    shape_count: shapes.length,
    extracted_texts,
    bundle_hash: hash,
    ...(legacy === undefined ? {} : { legacy_bundle_hash: legacy }),
  }
}

const message_saved = (value: unknown): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const entry = value as Partial<MessageEntry>
  const message = entry.message
  if (message === null || typeof message !== 'object' || Array.isArray(message)) return value
  const fallback = message.author_kind === 'owner' ? 'Owner' : 'Guest'
  return {
    ...entry,
    message: {
      ...message,
      author_name: saved_name(message.author_name, fallback),
      text: saved_message_text(message.text, message.author_kind),
    },
  }
}

function multiplayer_state_clean(value: unknown): unknown {
  const state = value as Partial<MultiplayerState> | null
  if (state === null || typeof state !== 'object' || !Array.isArray(state.drafts) ||
      !Array.isArray(state.messages)) return value
  return {
    ...state,
    drafts: state.drafts.map(draft_saved),
    messages: state.messages.map(message_saved),
  }
}

const multiplayer_state: StateFile<MultiplayerState> = {
  name: 'multiplayer.state', kind: 'multiplayer', bytes_max: 32 * 1024 * 1024,
  valid: state_valid,
  clean: multiplayer_state_clean,
}

export type DraftCreateInput = {
  readonly guest_id: string
  readonly guest_name: string
  readonly agent: string | null
  readonly text: string
  readonly shapes: readonly DocumentRecord[]
  readonly now_ms: number
  readonly request_id?: string | null
}

export type DraftAccepted = {
  readonly draft: FrozenDraft
  readonly text: string
}

export type DraftDecision =
  | { readonly ok: true; readonly state: 'dismissed'; readonly draft: FrozenDraft }
  | { readonly ok: true; readonly state: 'prepared'; readonly accepted: DraftAccepted }
  | { readonly ok: false; readonly code: 'missing' | 'settled' | 'stale_hash' | 'invalid_text' }

export function plain_words_valid(value: unknown): value is string {
  assert(guest_message_length_max > 0, 'words length is bounded')
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed.length === 0 || Array.from(trimmed).length > guest_message_length_max) return false
  const plain = !unplain_pattern.test(value)
  assert(!plain || trimmed.length > 0, 'valid words are non-empty')
  return plain
}

function people_words_valid(value: unknown, author_kind: 'owner' | 'guest'): value is string {
  assert(guest_message_length_max > 0, 'words length is bounded')
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed.length === 0 || Array.from(trimmed).length > guest_message_length_max) return false
  const marks_kept = author_kind === 'owner' || rtl_script_pattern.test(value)
  const visible = marks_kept ? value.replace(direction_mark_pattern, '') : value
  if (visible.trim().length === 0) return false
  const shown = visible.replace(visible_flag_pattern, '')
  const plain = !unplain_pattern.test(shown)
  assert(!plain || visible.trim().length > 0, 'valid words are non-empty')
  return plain
}

export function draft_bundle_hash(
  text: string,
  agent: string | null,
  shapes: readonly DocumentRecord[],
): string {
  assert(text.length > 0, 'a frozen draft has words')
  assert(shapes.length <= guest_draft_shapes_max, 'attached shapes are bounded')
  const canonical = JSON.stringify({ text, agent, shapes })
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16)
}

export function shape_sanitized(record: DocumentRecord): DocumentRecord {
  assert(record.typeName === 'shape', 'only shapes attach to a guest draft')
  const raw = record as DocumentRecord & { meta?: Record<string, unknown> }
  if (!raw.meta || typeof raw.meta !== 'object') {
    assert(typeof record.id === 'string', 'a shape has an id')
    return structuredClone(record)
  }
  const copy = structuredClone(raw)
  delete copy.meta![script_key]
  delete copy.meta!.sketch
  const stamp = shape_guest_stamp(copy)
  if (stamp !== null && person_name_clean(stamp.name) === stamp.name) {
    copy.meta![guest_meta_key] = { id: stamp.id, name: stamp.name }
  } else {
    delete copy.meta![guest_meta_key]
  }
  return copy
}

function draft_input_valid(input: DraftCreateInput): boolean {
  assert(typeof input.guest_id === 'string', 'a draft names its guest')
  if (!plain_words_valid(input.text)) return false
  if (input.agent !== null &&
      (!member_label_valid(input.agent) || !plain_words_valid(input.agent))) return false
  return input.shapes.length <= guest_draft_shapes_max
}

export class BoardMultiplayer {
  private messages: MessageEntry[] = []
  private drafts: FrozenDraft[] = []
  private spent_asks: readonly SpentAsk[] = []
  private changes_count = 0
  private stale = false
  private staff: readonly BoardMember[] = []
  private readonly order_epoch: string

  constructor(private readonly time: Time = time_real, private readonly disk?: Disk) {
    this.order_epoch = order_epoch_of(time)
    if (disk === undefined) return
    const saved = state_file_read(disk, multiplayer_state)
    if (saved === null) return
    this.messages = saved.messages.map((entry) => ({ ...entry }))
    this.drafts = saved.drafts.map((draft) => ({ ...draft }))
    this.spent_asks = saved.spent_asks ?? []
    this.changes_count = saved.changes
    this.orders_rebased(saved.order_epoch === this.order_epoch)
  }

  get changes(): number {
    this.ready()
    return this.changes_count
  }

  private ready(): void {
    assert(typeof this.stale === 'boolean', 'a stored board is fresh or stale')
    if (this.stale) this.reload()
  }

  staffed(members: readonly BoardMember[]): void {
    this.ready()
    assert(members.every(member_valid), 'a roster lists members')
    this.staff = members
    if (members.length !== 1) return
    const label = members[0]!.label
    const open = (draft: FrozenDraft) =>
      draft.state === 'pending' && draft.agent === null && (draft.target ?? null) === null
    if (!this.drafts.some(open)) return
    const next = this.drafts.map((draft) => (open(draft) ? { ...draft, target: label } : draft))
    this.commit(this.messages, next, this.changes_count + 1)
  }

  private reload(): void {
    assert(this.disk !== undefined, 'only a stored board reloads from disk')
    const saved = state_file_read(this.disk, multiplayer_state)
    this.stale = false
    if (saved === null) {
      this.messages = []
      this.drafts = []
      this.spent_asks = []
      this.changes_count = 0
      return
    }
    const current = saved.order_epoch === this.order_epoch
    this.messages = saved.messages.map((entry) => (current ? { ...entry } : { ...entry, order: 0 }))
    this.drafts = saved.drafts.map((draft) => ({ ...draft }))
    this.spent_asks = saved.spent_asks ?? []
    this.changes_count = saved.changes
    assert(this.messages.length <= guest_chat_messages_max, 'reloaded chat is bounded')
  }

  private orders_rebased(current: boolean): void {
    assert(this.messages.length <= guest_chat_messages_max, 'loaded chat is bounded')
    if (this.messages.length === 0) return
    const next = this.time.order_next()
    assert(Number.isSafeInteger(next) && next > 0, 'the message order is exact')
    if (current && next > this.messages.at(-1)!.order) return
    this.messages = this.messages.map((entry) => ({ ...entry, order: 0 }))
    this.commit(this.messages, this.drafts, this.changes_count)
  }

  private commit(
    messages: MessageEntry[], drafts: FrozenDraft[], changes: number,
    spent: readonly SpentAsk[] = this.spent_asks,
  ): void {
    assert(messages.length <= guest_chat_messages_max, 'chat stays bounded')
    assert(drafts.length <= guest_drafts_max * 2, 'draft history stays bounded')
    assert(spent.length <= spent_asks_max, 'spent ask keys stay bounded')
    assert(changes >= this.changes_count, 'changes never go back')
    if (this.disk !== undefined) {
      const kept = drafts.filter((draft) => draft.state !== 'accepted')
      try {
        state_file_write(this.disk, multiplayer_state, {
          messages, drafts: kept, changes, order_epoch: this.order_epoch, spent_asks: spent,
        })
      } catch (error) {
        this.stale = true
        try { this.reload() } catch {}
        throw error
      }
    }
    this.messages = messages
    this.drafts = drafts
    this.spent_asks = spent
    this.changes_count = changes
  }

  post_message(
    author_kind: 'owner' | 'guest',
    author_id: string | null,
    author_name: string,
    text: string,
  ): PeopleMessage | null {
    this.ready()
    const now_ms = this.time.now_ms()
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'message carries a timestamp')
    if (!people_words_valid(text, author_kind)) return null

    const message: PeopleMessage = {
      id: randomUUID(),
      author_kind,
      author_id,
      author_name,
      text: text.trim(),
      created_at_ms: Math.floor(now_ms),
    }
    const order = this.time.order_next()
    assert(Number.isSafeInteger(order), 'message order is exact')
    assert(order > (this.messages.at(-1)?.order ?? 0), 'a post follows all earlier messages')
    let kept = this.messages
    if (kept.length + 1 > guest_chat_messages_max) {
      const own = kept.findIndex((entry) =>
        author_kind === 'guest'
          ? entry.message.author_kind === 'guest' && entry.message.author_id === author_id
          : entry.message.author_kind === 'owner')
      if (own < 0) return null
      kept = kept.filter((_, index) => index !== own)
    }
    const next = [...kept, { message, order }]
    this.commit(next, this.drafts, this.changes_count + 1)
    assert(next.length <= guest_chat_messages_max, 'people chat stays bounded')
    return message
  }

  list_messages(after_order = -1): PeopleMessage[] {
    this.ready()
    assert(Number.isSafeInteger(after_order) && after_order >= -1, 'valid admission order')
    const shown = this.messages.filter((m) => m.order > after_order).map((m) => m.message)
    assert(shown.length <= guest_chat_messages_max, 'listed messages stay bounded')
    return shown
  }

  draft_create(
    input: DraftCreateInput,
  ): FrozenDraft | 'invalid' | 'forbidden_shape' | 'full' | 'conflict' | 'spent' {
    this.ready()
    assert(Number.isFinite(input.now_ms) && input.now_ms >= 0, 'draft has a timestamp')
    if (!draft_input_valid(input)) return 'invalid'

    const keyed = typeof input.request_id === 'string' ? input.request_id : null
    const held = keyed === null ? undefined : this.drafts.find((one) =>
      one.guest_id === input.guest_id && one.request_id === keyed && one.state === 'pending')
    const spent = held === undefined && keyed !== null && this.spent_asks.some((one) =>
      one.guest_id === input.guest_id && one.request_id === keyed)
    if (held === undefined && !spent &&
        this.drafts.filter((d) => d.state === 'pending').length >= guest_drafts_max) return 'full'

    const frozen_shapes: DocumentRecord[] = []
    let extracted: string[] = []
    let plain = true
    for (const shape of new Map(input.shapes.map((s) => [s.id, s])).values()) {
      const stamp = shape_guest_stamp(shape)
      if (stamp === null || stamp.id !== input.guest_id) return 'forbidden_shape'
      const clean = shape_sanitized(shape)
      frozen_shapes.push(clean)
      const texts = shape_texts_extract(clean)
      if (texts === null || shape_has_unplain(clean)) plain = false
      else extracted = extracted.concat(texts)
    }

    const text = input.text.trim()
    const bundle_hash = draft_bundle_hash(text, input.agent, frozen_shapes)
    if (held !== undefined) return held.bundle_hash === bundle_hash ||
      held.legacy_bundle_hash === bundle_hash ? held : 'conflict'
    if (!plain) return 'invalid'
    if (spent) return 'spent'

    const target = input.agent === null && this.staff.length === 1
      ? this.staff[0]!.label
      : null
    const draft: FrozenDraft = {
      id: randomUUID(),
      guest_id: input.guest_id,
      guest_name: input.guest_name,
      agent: input.agent,
      ...(target === null ? {} : { target }),
      text,
      shape_ids: frozen_shapes.map((s) => s.id),
      shape_count: frozen_shapes.length,
      extracted_texts: extracted,
      bundle_hash,
      created_at_ms: Math.floor(input.now_ms),
      state: 'pending',
      shapes: frozen_shapes,
      request_id: input.request_id ?? null,
    }
    const next = [...this.drafts, draft]
    if (next.length > guest_drafts_max * 2) {
      const oldest = next.findIndex((entry) => entry.state !== 'pending')
      assert(oldest >= 0, 'pending drafts fill at most half the history')
      next.splice(oldest, 1)
    }
    const spent_ask = keyed === null ? null : { guest_id: input.guest_id, request_id: keyed }
    const spent_next = spent_ask === null ? this.spent_asks
      : [...this.spent_asks, spent_ask].slice(-spent_asks_max)
    this.commit(this.messages, next, this.changes_count + 1, spent_next)
    assert(draft.shapes.length === draft.shape_count, 'frozen shape count matches')
    return draft
  }

  draft_cancel(draft_id: string, guest_id: string): boolean {
    this.ready()
    assert(draft_id.length > 0 && guest_id.length > 0, 'cancel names draft and guest')
    const at = this.drafts.findIndex(
      (d) => d.id === draft_id && d.guest_id === guest_id && d.state === 'pending',
    )
    if (at < 0) return false
    const next = this.drafts.map((draft, index) =>
      index === at ? { ...draft, state: 'dismissed' as const } : draft)
    this.commit(this.messages, next, this.changes_count + 1)
    assert(next[at]!.state === 'dismissed', 'cancelled draft is dismissed')
    return true
  }

  draft_decide(
    draft_id: string,
    bundle_hash: string,
    action: 'accept' | 'dismiss',
    edited_text?: unknown,
  ): DraftDecision {
    this.ready()
    assert(action === 'accept' || action === 'dismiss', 'decision is accept or dismiss')
    const at = this.drafts.findIndex((d) => d.id === draft_id)
    if (at < 0) return { ok: false, code: 'missing' }

    const found = this.drafts[at]!
    if (found.state !== 'pending') return { ok: false, code: 'settled' }
    if (found.bundle_hash !== bundle_hash) return { ok: false, code: 'stale_hash' }

    if (action === 'dismiss') {
      const next = this.drafts.map((draft, index) =>
        index === at ? { ...draft, state: 'dismissed' as const } : draft)
      this.commit(this.messages, next, this.changes_count + 1)
      const dismissed = next[at]!
      assert(dismissed.state === 'dismissed', 'dismissed draft stays dismissed')
      return { ok: true, state: 'dismissed', draft: dismissed }
    }

    const final_text = edited_text === undefined ? found.text : edited_text
    if (!plain_words_valid(final_text)) return { ok: false, code: 'invalid_text' }

    return { ok: true, state: 'prepared', accepted: { draft: found, text: final_text.trim() } }
  }

  draft_retired(draft_id: string): void {
    this.ready()
    assert(draft_id.length > 0, 'a retired approval names its draft')
    const at = this.drafts.findIndex((draft) => draft.id === draft_id)
    if (at < 0) return
    const draft = this.drafts[at]!
    assert(
      draft.state === 'accepted' || draft.state === 'pending',
      'a saved approval retires an accepted draft',
    )
    const next = this.drafts.filter((entry) => entry.id !== draft_id)
    assert(next.length === this.drafts.length - 1, 'one draft retires')
    this.commit(this.messages, next, this.changes_count + 1)
  }

  draft_committed(draft_id: string): void {
    this.ready()
    const at = this.drafts.findIndex((draft) => draft.id === draft_id)
    const draft = this.drafts[at]
    if (draft === undefined) return
    assert(draft.state === 'pending', 'an approval commits once')
    const next = this.drafts.map((entry, index) =>
      index === at ? { ...draft, state: 'accepted' as const } : entry)
    this.commit(this.messages, next, this.changes_count + 1)
  }

  draft_approved(draft_id: string): void {
    this.ready()
    assert(draft_id.length > 0, 'an approved draft is named')
    const at = this.drafts.findIndex((draft) => draft.id === draft_id)
    const draft = this.drafts[at]
    if (draft === undefined || draft.state === 'accepted') return
    const next = this.drafts.map((entry, index) =>
      index === at ? { ...draft, state: 'accepted' as const } : entry)
    assert(next.length === this.drafts.length, 'settling a draft keeps the draft history')
    this.commit(this.messages, next, this.changes_count + 1)
    assert(this.drafts[at]!.state === 'accepted', 'a journal approval settles its draft')
  }

  draft_hash_legacy(draft_id: string): string | null {
    assert(draft_id.length > 0, 'legacy hash lookup names its draft')
    const draft = this.drafts.find((one) => one.id === draft_id)
    const legacy = typeof draft?.legacy_bundle_hash === 'string' ? draft.legacy_bundle_hash : null
    assert(legacy === null || plain_words_valid(legacy), 'a legacy hash is a frozen hash')
    return legacy
  }

  list_drafts(guest_id: string | null = null): GuestDraftView[] {
    this.ready()
    assert(guest_id === null || guest_id.length > 0, 'optional guest filter is non-empty')
    const matching =
      guest_id === null ? this.drafts : this.drafts.filter((d) => d.guest_id === guest_id)
    const views = matching.map(({ shapes: _, legacy_bundle_hash: __, ...view }) => view)
    assert(views.length <= guest_drafts_max * 2, 'listed drafts stay bounded')
    return views
  }
}
