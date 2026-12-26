// Per-board multiplayer state: a people-only chat lane (strictly separate from BoardEvents and
// brief.md) and frozen Guest Drafts awaiting the owner's Accept or Dismiss.

import { createHash, randomUUID } from 'node:crypto'
import { time_real, type Time } from '../shared/time'
import { assert } from '../shared/assert'
import { member_label_valid } from '../shared/board_member'
import { script_key } from '../shared/board_script'
import {
  guest_chat_messages_max,
  guest_draft_shapes_max,
  guest_drafts_max,
  guest_message_length_max,
  guest_meta_key,
  shape_guest_stamp,
  shape_texts_extract,
  unplain_pattern,
  type GuestDraftView,
  type PeopleMessage,
} from '../shared/multiplayer'
import type { DocumentRecord } from '../shared/document_hash'

export type FrozenDraft = GuestDraftView & {
  readonly shapes: readonly DocumentRecord[]
}

export type DraftCreateInput = {
  readonly guest_id: string
  readonly guest_name: string
  readonly agent: string | null
  readonly text: string
  readonly shapes: readonly DocumentRecord[]
  readonly now_ms: number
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

// Deterministic SHA-256 digest of a frozen guest draft so the owner's Accept tap proves they
// approved the exact transcript and shape snapshot (no bait-and-switch).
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

function shape_sanitized(record: DocumentRecord): DocumentRecord {
  assert(record.typeName === 'shape', 'only shapes attach to a guest draft')
  const raw = record as DocumentRecord & { meta?: Record<string, unknown> }
  if (!raw.meta || typeof raw.meta !== 'object') {
    assert(typeof record.id === 'string', 'a shape has an id')
    return structuredClone(record)
  }
  const copy = structuredClone(raw)
  delete copy.meta![script_key]
  delete copy.meta!.sketch
  // The stamp holds the guest's id and name alone: anything else in it is not reviewed (#169).
  const stamp = shape_guest_stamp(copy)
  if (stamp !== null) copy.meta![guest_meta_key] = { id: stamp.id, name: stamp.name }
  return copy
}

export class BoardMultiplayer {
  private readonly messages: { message: PeopleMessage; order: number }[] = []
  private readonly drafts: FrozenDraft[] = []
  private changes_count = 0

  constructor(private readonly time: Time = time_real) {}

  get changes(): number {
    return this.changes_count
  }

  post_message(
    author_kind: 'owner' | 'guest',
    author_id: string | null,
    author_name: string,
    text: string,
  ): PeopleMessage | null {
    const now_ms = this.time.now_ms()
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'message carries a timestamp')
    if (!plain_words_valid(text)) return null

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
    this.messages.push({ message, order })
    if (this.messages.length > guest_chat_messages_max) this.messages.shift()
    this.changes_count += 1
    assert(this.messages.length <= guest_chat_messages_max, 'people chat stays bounded')
    return message
  }

  // Admission and messages share one sequence, even when their dates are identical.
  list_messages(after_order = 0): PeopleMessage[] {
    assert(Number.isSafeInteger(after_order) && after_order >= 0, 'valid admission order')
    const shown = this.messages.filter((m) => m.order > after_order).map((m) => m.message)
    assert(shown.length <= guest_chat_messages_max, 'listed messages stay bounded')
    return shown
  }

  // Freeze a guest's prompt + their attached shapes under a SHA-256 hash. Every string inside
  // any attached shape is extracted verbatim so hidden text cannot sneak past review.
  draft_create(input: DraftCreateInput): FrozenDraft | 'invalid' | 'forbidden_shape' | 'full' {
    assert(Number.isFinite(input.now_ms) && input.now_ms >= 0, 'draft has a timestamp')
    if (!plain_words_valid(input.text)) return 'invalid'
    if (
      input.agent !== null &&
      (!member_label_valid(input.agent) || !plain_words_valid(input.agent))
    ) {
      return 'invalid'
    }
    if (input.shapes.length > guest_draft_shapes_max) return 'invalid'

    const pending_count = this.drafts.filter((d) => d.state === 'pending').length
    if (pending_count >= guest_drafts_max) return 'full'

    const frozen_shapes: DocumentRecord[] = []
    const extracted: string[] = []
    // A shape named twice is attached once: a draft holds each record once (#161).
    for (const shape of new Map(input.shapes.map((s) => [s.id, s])).values()) {
      const stamp = shape_guest_stamp(shape)
      if (stamp === null || stamp.id !== input.guest_id) return 'forbidden_shape'
      const clean = shape_sanitized(shape)
      const texts = shape_texts_extract(clean)
      if (texts === null) return 'invalid'
      frozen_shapes.push(clean)
      for (const line of texts) {
        if (unplain_pattern.test(line)) return 'invalid'
        extracted.push(line)
      }
    }

    const text = input.text.trim()
    const bundle_hash = draft_bundle_hash(text, input.agent, frozen_shapes)
    const draft: FrozenDraft = {
      id: randomUUID(),
      guest_id: input.guest_id,
      guest_name: input.guest_name,
      agent: input.agent,
      text,
      shape_ids: frozen_shapes.map((s) => s.id),
      shape_count: frozen_shapes.length,
      extracted_texts: extracted,
      bundle_hash,
      created_at_ms: Math.floor(input.now_ms),
      state: 'pending',
      shapes: frozen_shapes,
    }
    this.drafts.push(draft)
    if (this.drafts.length > guest_drafts_max * 2) {
      const oldest = this.drafts.findIndex((entry) => entry.state !== 'pending')
      assert(oldest >= 0, 'pending drafts fill at most half the history')
      this.drafts.splice(oldest, 1)
    }
    this.changes_count += 1
    assert(draft.shapes.length === draft.shape_count, 'frozen shape count matches')
    return draft
  }

  draft_cancel(draft_id: string, guest_id: string): boolean {
    assert(draft_id.length > 0 && guest_id.length > 0, 'cancel names draft and guest')
    const at = this.drafts.findIndex(
      (d) => d.id === draft_id && d.guest_id === guest_id && d.state === 'pending',
    )
    if (at < 0) return false
    const updated: FrozenDraft = { ...this.drafts[at]!, state: 'dismissed' }
    this.drafts[at] = updated
    this.changes_count += 1
    assert(this.drafts[at]!.state === 'dismissed', 'cancelled draft is dismissed')
    return true
  }

  draft_decide(
    draft_id: string,
    bundle_hash: string,
    action: 'accept' | 'dismiss',
    edited_text?: unknown,
  ): DraftDecision {
    assert(action === 'accept' || action === 'dismiss', 'decision is accept or dismiss')
    const at = this.drafts.findIndex((d) => d.id === draft_id)
    if (at < 0) return { ok: false, code: 'missing' }

    const found = this.drafts[at]!
    if (found.state !== 'pending') return { ok: false, code: 'settled' }
    if (found.bundle_hash !== bundle_hash) return { ok: false, code: 'stale_hash' }

    if (action === 'dismiss') {
      const next: FrozenDraft = { ...found, state: 'dismissed' }
      this.drafts[at] = next
      this.changes_count += 1
      assert(next.state === 'dismissed', 'dismissed draft stays dismissed')
      return { ok: true, state: 'dismissed', draft: next }
    }

    const final_text = edited_text === undefined ? found.text : edited_text
    if (!plain_words_valid(final_text)) return { ok: false, code: 'invalid_text' }

    return { ok: true, state: 'prepared', accepted: { draft: found, text: final_text.trim() } }
  }

  draft_retired(draft_id: string): void {
    assert(draft_id.length > 0, 'a retired approval names its draft')
    const at = this.drafts.findIndex((draft) => draft.id === draft_id)
    if (at < 0) return
    const draft = this.drafts[at]!
    assert(draft.state === 'accepted', 'a saved approval retires an accepted draft')
    this.drafts.splice(at, 1)
    this.changes_count++
  }

  // Validation leaves the pending entry in place. Publish only after the
  // journal commits, so a failed enqueue needs no compensating mutation.
  draft_committed(draft_id: string): void {
    const at = this.drafts.findIndex((draft) => draft.id === draft_id)
    const draft = this.drafts[at]
    assert(draft !== undefined, 'a synchronous approval keeps its draft')
    assert(draft.state === 'pending', 'an approval commits once')
    this.drafts[at] = { ...draft, state: 'accepted' }
    this.changes_count++
  }

  list_drafts(guest_id: string | null = null): GuestDraftView[] {
    assert(guest_id === null || guest_id.length > 0, 'optional guest filter is non-empty')
    const matching =
      guest_id === null ? this.drafts : this.drafts.filter((d) => d.guest_id === guest_id)
    const views = matching.map(({ shapes: _, ...view }) => view)
    assert(views.length <= guest_drafts_max * 2, 'listed drafts stay bounded')
    return views
  }
}
