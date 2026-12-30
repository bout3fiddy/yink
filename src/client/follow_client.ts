import { useEffect, useState } from 'react'
import { assert } from '../shared/assert'
import { chat_wait_ms } from '../shared/constants'
import {
  follow_draft_key,
  follow_drafts_max,
  follow_read_batch,
  follow_state_valid,
  read_lanes_merge,
  follow_writer_pattern,
  path_follow,
  type FollowDraftPatch,
  type FollowPatch,
  type FollowPlace,
  type FollowPlacePatch,
  type FollowReadPatch,
  type FollowReads,
  type FollowState,
} from '../shared/follow_state'
import { page_write } from './page_generation'
import { held_fetch } from './held_fetch'
import { poll_fetch } from './poll_fetch'
import { on_return } from './reconnect_watch'
import { signal_within } from './signal_within'

export type RemoteDraft = {
  readonly board: string
  readonly chat: string | null
  readonly text: string
}

type PlaceListener = (place: FollowPlace, initial: boolean) => void
type ReadsListener = (reads: Readonly<Record<string, FollowReads>>) => void
type DraftListener = (draft: RemoteDraft, initial: boolean) => void
type OwnDraftListener = (draft: RemoteDraft) => void
type LocalPageTurnListener = (session: string) => void

const request_timeout_ms = 5000
const poll_timeout_ms = chat_wait_ms + request_timeout_ms
const poll_retry_ms = 1500
const poll_pause_ms = 50
const draft_debounce_ms = 200
const queue_max = 32
const retired_epochs_max = 16
const writer_key = 'tldraw-sync.follow.writer'
const draft_order_key = 'tldraw-sync.follow.order'

export function follow_read(since: number | null, gone: AbortSignal, epoch?: string) {
  const query =
    since === null ? '' : epoch !== undefined ? `?since=${since}&epoch=${epoch}` : `?since=${since}`
  const timeout = since === null ? request_timeout_ms : poll_timeout_ms
  const signal = signal_within(timeout, gone)
  const ask = since === null ? poll_fetch : held_fetch
  return ask(path_follow + query, { cache: 'no-store', signal })
}

export function follow_write(patch: FollowPatch): Promise<Response> {
  return poll_fetch(path_follow, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
    cache: 'no-store',
    signal: AbortSignal.timeout(request_timeout_ms),
  }, page_write)
}

function writer_random(): string {
  const bytes = new Uint8Array(8)
  globalThis.crypto?.getRandomValues(bytes)
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `tab_${hex || '0000000000000000'}`
}

function writer_create(): string | null {
  try {
    const kept = window.sessionStorage.getItem(writer_key)
    if (kept !== null && follow_writer_pattern.test(kept)) return kept
    const writer = writer_random()
    window.sessionStorage.setItem(writer_key, writer)
    return writer
  } catch {
    return null
  }
}

function draft_key_split(key: string): { readonly board: string; readonly chat: string | null } {
  const colon = key.indexOf(':')
  return colon < 0
    ? { board: key, chat: null }
    : { board: key.slice(0, colon), chat: key.slice(colon + 1) }
}

type Watch = {
  leave: () => void
  poll:
    | { phase: 'idle' }
    | { phase: 'waiting'; timer: number }
    | { phase: 'reading' | 'restarting'; owner: AbortController }
}

type PostResult = 'sent' | 'rejected' | 'lost'

function read_patch_merge(prior: FollowReadPatch, next: FollowReadPatch): FollowReadPatch {
  const all = Math.max(prior.all ?? 0, next.all ?? 0)
  const lanes = read_lanes_merge(all, prior.lanes ?? {}, next.lanes ?? {})
  for (const patch of [prior, next]) {
    if (
      patch.chat && patch.seq !== undefined &&
      patch.seq > Math.max(all, lanes[patch.chat] ?? 0)
    ) {
      lanes[patch.chat] = patch.seq
    }
  }
  return { kind: 'read', board: next.board, all, lanes, writer: next.writer }
}

function delivery(next: { seq: number; writer: string | null }, seen: number, writer: string) {
  if (next.seq <= seen) return 'stale'
  return next.writer === writer ? 'echo' : 'remote'
}

export class FollowHub {
  private fallback_writer: string | null = null
  private readonly page_writer = writer_random()
  private watch: Watch | null = null
  private state: FollowState | null = null
  private applied_place_seq = 0
  private deferred: { place: FollowPlace; initial: boolean } | null = null
  private remote_shown = false
  private readonly applied_draft_seq = new Map<string, number>()
  private readonly retired_epochs = new Set<string>()
  private epoch_generation = 0

  private readonly place_listeners = new Set<PlaceListener>()
  private readonly reads_listeners = new Set<ReadsListener>()
  private readonly draft_listeners = new Set<DraftListener>()
  private readonly own_draft_listeners = new Set<OwnDraftListener>()
  private readonly local_page_turn_listeners = new Set<LocalPageTurnListener>()

  private readonly queue: FollowPatch[] = []
  private writing: {
    patch: FollowPatch
    watch: Watch
    cleared: boolean
    baseline: number
    replacement: string | null
    generation: number
    reply_epoch?: string
  } | null = null
  private readonly drafts = new Map<string, { timer: number; patch: FollowDraftPatch }>()
  private readonly failed_drafts = new Map<string, FollowDraftPatch>()
  private readonly uncertain_drafts = new Map<string, number>()
  private readonly cleared_intents = new Set<string>()
  private readonly cleared_drafts = new Map<
    string,
    { baseline: number; replacement: string | null; expected: number }
  >()
  private readonly failed_reads = new Map<string, FollowReadPatch>()
  private failed_place: FollowPlacePatch | null = null
  private draft_order_floor = 0

  private get writer(): string {
    const named = writer_create()
    if (named !== null) return named
    return (this.fallback_writer ??= writer_random())
  }

  active(): boolean {
    return this.watch !== null
  }

  latest(): FollowState | null {
    return this.state
  }

  draft_clear_safe(board: string, chat: string | null | undefined, sent: string): boolean {
    const key = follow_draft_key(board, chat)
    const entry = this.state?.drafts[key]
    if (entry === undefined || entry.writer === this.writer || entry.text === sent) return true
    if (this.local_draft_supersedes(key, entry.seq)) return true
    this.drop_draft(key, entry.text)
    return false
  }

  private local_draft_supersedes(key: string, seq: number): boolean {
    const writing = this.writing
    if (
      writing?.patch.kind === 'draft' &&
      follow_draft_key(writing.patch.board, writing.patch.chat) === key &&
      (writing.patch.expected_seq ?? 0) >= seq
    ) return true
    const failed = this.failed_drafts.get(key)
    if (failed !== undefined && (failed.expected_seq ?? 0) >= seq) return true
    const uncertain = this.uncertain_drafts.get(key)
    return uncertain !== undefined && uncertain >= seq
  }

  private remember_uncertain(patch: FollowDraftPatch): void {
    const key = follow_draft_key(patch.board, patch.chat)
    const prior = this.uncertain_drafts.get(key) ?? 0
    this.uncertain_drafts.delete(key)
    this.uncertain_drafts.set(key, Math.max(prior, patch.expected_seq ?? 0))
    if (this.uncertain_drafts.size > follow_drafts_max) {
      const oldest = this.uncertain_drafts.keys().next().value
      if (oldest !== undefined) this.uncertain_drafts.delete(oldest)
    }
    assert(this.uncertain_drafts.size <= follow_drafts_max, 'uncertain drafts stay bounded')
  }

  private drop_draft(key: string, replacement: string | null = null): void {
    this.draft_cleared(key)
    const pending = this.drafts.get(key)
    if (pending !== undefined) {
      window.clearTimeout(pending.timer)
      this.drafts.delete(key)
    }
    this.failed_drafts.delete(key)
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const item = this.queue[index]
      if (item === undefined || item.kind !== 'draft') continue
      if (follow_draft_key(item.board, item.chat) === key) this.queue.splice(index, 1)
    }
    const writing = this.writing
    if (
      writing?.patch.kind === 'draft' &&
      follow_draft_key(writing.patch.board, writing.patch.chat) === key
    ) {
      writing.cleared = true
      writing.baseline = this.state?.drafts[key]?.seq ?? 0
      writing.replacement = replacement
    }
  }

  private remember_cleared(
    patch: FollowDraftPatch,
    baseline: number,
    replacement: string | null,
  ): void {
    const key = follow_draft_key(patch.board, patch.chat)
    this.cleared_drafts.delete(key)
    this.cleared_drafts.set(key, { baseline, replacement, expected: patch.expected_seq ?? 0 })
    if (this.cleared_drafts.size > follow_drafts_max) {
      const oldest = this.cleared_drafts.keys().next().value
      if (oldest !== undefined) this.cleared_drafts.delete(oldest)
    }
    assert(this.cleared_drafts.size <= follow_drafts_max, 'cleared drafts stay bounded')
    if (this.state !== null) this.clear_landed_drafts(this.state)
  }

  private clear_landed_drafts(next: FollowState): void {
    for (const [key, record] of [...this.cleared_drafts]) {
      const entry = next.drafts[key]
      if (entry === undefined || entry.text === '') {
        this.cleared_drafts.delete(key)
        continue
      }
      if (entry.seq <= record.baseline) continue
      if (entry.writer !== this.writer) {
        if (record.replacement === null) {
          this.cleared_drafts.delete(key)
          continue
        }
        record.baseline = entry.seq
        record.replacement = entry.text
        continue
      }
      this.cleared_drafts.delete(key)
      const { board, chat } = draft_key_split(key)
      const text =
        record.replacement !== null && record.baseline > record.expected
          ? record.replacement
          : ''
      this.draft_now(board, chat, text, entry.text)
    }
  }

  private clear_sent_draft(
    patch: FollowDraftPatch,
    baseline: number,
    replacement: string | null,
  ): void {
    const key = follow_draft_key(patch.board, patch.chat)
    const entry = this.state?.drafts[key]
    if (entry === undefined || entry.text === '' || entry.writer !== this.writer) return
    const text =
      replacement !== null && baseline > (patch.expected_seq ?? 0) ? replacement : ''
    if (entry.text === text) return
    this.draft_now(patch.board, patch.chat ?? null, text, entry.text)
  }

  private draft_order_next(key: string): number {
    let highest = Math.max(
      this.draft_order_floor,
      this.state?.drafts[key]?.order ?? 0,
      Date.now(),
    )
    const stores: Storage[] = []
    for (const pick of [() => window.localStorage, () => window.sessionStorage]) {
      try {
        const store = pick()
        const raw = store.getItem(draft_order_key)
        stores.push(store)
        if (raw !== null && /^[0-9]{1,20}$/u.test(raw)) {
          const kept = Number(raw)
          if (Number.isSafeInteger(kept) && kept > highest) highest = kept
        }
      } catch {
        continue
      }
    }
    const next = highest < Number.MAX_SAFE_INTEGER ? highest + 1 : highest
    this.draft_order_floor = next
    for (const store of stores) {
      try {
        store.setItem(draft_order_key, String(next))
      } catch {
        continue
      }
    }
    return next
  }

  private draft_cleared(key: string): void {
    this.cleared_intents.delete(key)
    this.cleared_intents.add(key)
    if (this.cleared_intents.size > follow_drafts_max) {
      const drafts = this.state?.drafts ?? {}
      const drop = [...this.cleared_intents].find((one) => !Object.hasOwn(drafts, one)) ??
        this.cleared_intents.values().next().value
      if (drop !== undefined) this.cleared_intents.delete(drop)
    }
    assert(this.cleared_intents.size <= follow_drafts_max, 'draft clear intents stay bounded')
  }

  private draft_landed(patch: FollowDraftPatch): boolean {
    const entry = this.state?.drafts[follow_draft_key(patch.board, patch.chat)]
    if (patch.text === '') return entry === undefined || entry.text === ''
    if (entry === undefined || entry.writer !== patch.writer || entry.text !== patch.text) {
      return false
    }
    return patch.order === undefined || entry.order === patch.order
  }

  private draft_newer_waiting(key: string): boolean {
    return (
      this.drafts.has(key) ||
      this.failed_drafts.has(key) ||
      this.queue.some(
        (item) => item.kind === 'draft' && follow_draft_key(item.board, item.chat) === key,
      )
    )
  }

  private own_drafts_unconfirmed(next: FollowState): void {
    if (this.state === null) return
    const writing = this.writing
    for (const [key, entry] of Object.entries(this.state.drafts)) {
      if (entry.writer !== this.writer || entry.text === '') continue
      if (next.drafts[key] !== undefined) continue
      if (this.cleared_intents.has(key) || this.cleared_drafts.has(key)) continue
      if (
        this.draft_newer_waiting(key) ||
        (writing?.patch.kind === 'draft' &&
          follow_draft_key(writing.patch.board, writing.patch.chat) === key)
      ) continue
      const { board, chat } = draft_key_split(key)
      this.failed_drafts.set(
        key,
        this.draft_rebased(
          {
            kind: 'draft',
            board,
            ...(chat ? { chat } : {}),
            text: entry.text,
            writer: entry.writer,
            ...(entry.order !== undefined ? { order: entry.order } : {}),
          },
          undefined,
        ),
      )
    }
  }

  private clear_intents_settle(next: FollowState): void {
    for (const key of [...this.cleared_intents]) {
      const entry = next.drafts[key]
      if (entry === undefined || entry.text === '' || entry.writer !== this.writer) {
        this.cleared_intents.delete(key)
      }
    }
  }

  private draft_rebased(patch: FollowDraftPatch, epoch: string | undefined): FollowDraftPatch {
    return {
      kind: 'draft',
      board: patch.board,
      ...(patch.chat ? { chat: patch.chat } : {}),
      text: patch.text,
      writer: patch.writer,
      expected_seq: 0,
      ...(patch.expected_text !== undefined ? { expected_text: patch.expected_text } : {}),
      ...(patch.order !== undefined ? { order: patch.order } : {}),
      ...(epoch !== undefined ? { epoch } : {}),
    }
  }

  private rebase_drafts(epoch: string | undefined): void {
    for (const [key, patch] of this.failed_drafts) {
      this.failed_drafts.set(key, this.draft_rebased(patch, epoch))
    }
    for (let index = 0; index < this.queue.length; index += 1) {
      const item = this.queue[index]
      if (item?.kind === 'draft') this.queue[index] = this.draft_rebased(item, epoch)
    }
    for (const entry of this.drafts.values()) {
      Object.assign(entry.patch, this.draft_rebased(entry.patch, epoch))
    }
  }

  private clear_crossed_draft(patch: FollowDraftPatch): void {
    const key = follow_draft_key(patch.board, patch.chat)
    const entry = this.state?.drafts[key]
    if (entry === undefined || entry.writer !== this.writer) return
    if (entry.text === '' || entry.text !== patch.text) return
    if (entry.order !== patch.order) return
    this.draft_now(patch.board, patch.chat ?? null, '', entry.text)
  }

  private draft_now(board: string, chat: string | null, text: string, expected_text: string): void {
    if (!this.watch) return
    const key = follow_draft_key(board, chat)
    this.cleared_drafts.delete(key)
    if (text === '') this.draft_cleared(key)
    else this.cleared_intents.delete(key)
    const pending = this.drafts.get(key)
    if (pending !== undefined) window.clearTimeout(pending.timer)
    this.drafts.delete(key)
    const writing = this.writing
    if (
      writing?.patch.kind === 'draft' &&
      follow_draft_key(writing.patch.board, writing.patch.chat) === key
    ) writing.cleared = false
    this.enqueue({
      kind: 'draft',
      board,
      ...(chat ? { chat } : {}),
      text,
      writer: this.writer,
      expected_text,
      expected_seq: this.state?.drafts[key]?.seq ?? 0,
      order: this.draft_order_next(key),
      ...(this.state?.epoch !== undefined ? { epoch: this.state.epoch } : {}),
    })
  }

  latest_place(): FollowPlace | null {
    if (!this.watch || this.moving()) return null
    return this.state?.place ?? null
  }

  private moving(): boolean {
    if (this.writing?.watch === this.watch && this.writing.patch.kind === 'place') return true
    return this.queue.some((patch) => patch.kind === 'place')
  }

  enable(on: boolean): void {
    if (this.active() === on) return
    if (on) {
      this.watch = { leave: on_return(() => this.poll()), poll: { phase: 'idle' } }
      this.poll()
    } else {
      this.stop()
    }
  }

  on_place(listener: PlaceListener): () => void {
    this.place_listeners.add(listener)
    return () => {
      this.place_listeners.delete(listener)
    }
  }

  on_local_page_turn(listener: LocalPageTurnListener): () => void {
    this.local_page_turn_listeners.add(listener)
    return () => {
      this.local_page_turn_listeners.delete(listener)
    }
  }

  local_page_turned(session: string): void {
    for (const listener of this.local_page_turn_listeners) listener(session)
  }

  on_reads(listener: ReadsListener): () => void {
    this.reads_listeners.add(listener)
    return () => {
      this.reads_listeners.delete(listener)
    }
  }

  on_draft(listener: DraftListener): () => void {
    this.draft_listeners.add(listener)
    return () => {
      this.draft_listeners.delete(listener)
    }
  }

  on_own_draft(listener: OwnDraftListener): () => void {
    this.own_draft_listeners.add(listener)
    return () => {
      this.own_draft_listeners.delete(listener)
    }
  }

  push_place(patch: Omit<FollowPlacePatch, 'kind' | 'writer'>): void {
    if (!this.watch) return
    this.remote_shown = false
    this.failed_place = null
    this.enqueue({ kind: 'place', ...patch, writer: this.page_writer })
  }

  push_read(patch: Omit<FollowReadPatch, 'kind' | 'writer'>): void {
    if (!this.watch) return
    this.enqueue({ kind: 'read', ...patch, writer: this.page_writer })
  }

  push_draft(
    board: string,
    chat: string | null | undefined,
    text: string,
    expected_text?: string,
  ): void {
    if (!this.watch) return
    const key = follow_draft_key(board, chat)
    this.cleared_drafts.delete(key)
    if (text === '') this.draft_cleared(key)
    else this.cleared_intents.delete(key)
    const writing = this.writing
    if (
      writing?.patch.kind === 'draft' &&
      follow_draft_key(writing.patch.board, writing.patch.chat) === key
    ) writing.cleared = false
    const existing = this.drafts.get(key)
    if (existing) window.clearTimeout(existing.timer)
    this.failed_drafts.delete(key)
    const patch: FollowDraftPatch = {
      kind: 'draft',
      board,
      ...(chat ? { chat } : {}),
      text,
      writer: this.writer,
      expected_seq: this.state?.drafts[key]?.seq ?? 0,
      order: this.draft_order_next(key),
      ...(expected_text !== undefined ? { expected_text } : {}),
      ...(this.state?.epoch !== undefined ? { epoch: this.state.epoch } : {}),
    }
    if (text === '') {
      this.drafts.delete(key)
      this.enqueue(patch)
      return
    }
    const timer = window.setTimeout(() => {
      if (this.drafts.get(key)?.patch !== patch) return
      this.drafts.delete(key)
      this.enqueue(patch)
    }, draft_debounce_ms)
    this.drafts.set(key, { timer, patch })
  }

  cancel_draft(board: string, chat: string | null | undefined): void {
    const key = follow_draft_key(board, chat)
    const entry = this.state?.drafts[key]
    const replacement =
      entry !== undefined && entry.writer !== this.writer && entry.text !== '' ? entry.text : null
    this.drop_draft(key, replacement)
  }

  private stop(): void {
    const watch = this.watch
    if (!watch) return
    this.watch = null
    this.deferred = null
    this.remote_shown = false
    watch.leave()
    const poll = watch.poll
    if (poll.phase === 'waiting') window.clearTimeout(poll.timer)
    if (poll.phase === 'reading' || poll.phase === 'restarting') poll.owner.abort()
    for (const draft of this.drafts.values()) window.clearTimeout(draft.timer)
    this.drafts.clear()
    this.failed_drafts.clear()
    this.uncertain_drafts.clear()
    this.cleared_drafts.clear()
    this.failed_reads.clear()
    this.failed_place = null
    this.queue.length = 0
  }

  private enqueue(patch: FollowPatch): void {
    if (patch.kind === 'read') {
      const failed = this.failed_reads.get(patch.board)
      if (failed !== undefined) {
        this.failed_reads.delete(patch.board)
        patch = read_patch_merge(failed, patch)
      }
    }
    if (patch.kind === 'draft') {
      const key = follow_draft_key(patch.board, patch.chat)
      this.failed_drafts.delete(key)
      const index = this.queue.findIndex(
        (item) => item.kind === 'draft' && follow_draft_key(item.board, item.chat) === key,
      )
      if (index >= 0) this.queue.splice(index, 1)
    }
    if (this.queue.length >= queue_max) this.queue.shift()
    this.queue.push(patch)
    if (!this.writing) void this.drain()
  }

  private async drain(): Promise<void> {
    while (this.watch && !this.writing && this.queue.length > 0) {
      const patch = this.queue.shift()!
      const watch = this.watch
      const writing = {
        patch, watch, cleared: false, baseline: 0, replacement: null,
        generation: this.epoch_generation, reply_epoch: undefined,
      }
      this.writing = writing
      let sent: PostResult = 'lost'
      try {
        sent = await this.post(patch, watch)
      } finally {
        this.writing = null
        this.place_flush()
      }
      const crossed = writing.generation !== this.epoch_generation
      if (sent === 'sent' && patch.kind === 'draft' && !crossed) {
        this.uncertain_drafts.delete(follow_draft_key(patch.board, patch.chat))
      }
      if (writing.cleared && patch.kind === 'draft') {
        if (this.watch === watch) {
          if (!crossed) {
            if (sent === 'sent') {
              this.clear_sent_draft(patch, writing.baseline, writing.replacement)
            } else {
              this.remember_cleared(patch, writing.baseline, writing.replacement)
            }
          } else {
            this.clear_crossed_draft(patch)
          }
        }
        continue
      }
      if (patch.kind === 'draft') {
        const key = follow_draft_key(patch.board, patch.chat)
        const quiet = this.draft_landed(patch) || this.draft_newer_waiting(key)
        const epoch_refused =
          !crossed && patch.epoch !== undefined && writing.reply_epoch !== patch.epoch
        const restarted = this.watch !== watch
        if (sent === 'sent') {
          if (!quiet && this.watch !== null && (crossed || epoch_refused || restarted)) {
            this.enqueue(crossed || epoch_refused ? this.draft_rebased(patch, undefined) : patch)
          }
          continue
        }
        const failed_patch = crossed ? this.draft_rebased(patch, this.state?.epoch) : patch
        if (restarted) {
          if (!quiet && this.watch !== null) this.failed_drafts.set(key, failed_patch)
          continue
        }
        if (sent === 'lost' && !crossed) this.remember_uncertain(patch)
        if (this.draft_newer_waiting(key)) continue
        this.failed_drafts.set(key, failed_patch)
        continue
      }
      if (sent === 'sent' || this.watch !== watch) continue
      if (patch.kind === 'place') {
        const newer = this.queue.some((item) => item.kind === 'place')
        if (!newer && !this.remote_shown) this.failed_place = patch
        continue
      }
      if (patch.kind === 'read' && sent === 'lost') {
        const prior = this.failed_reads.get(patch.board)
        this.failed_reads.set(patch.board, prior ? read_patch_merge(prior, patch) : patch)
      }
    }
  }

  private retry_failed(): void {
    if (this.watch === null) return
    const place = this.failed_place
    this.failed_place = null
    const held = place !== null && !this.remote_shown ? [place] : []
    const failed = [...held, ...this.failed_drafts.values(), ...this.failed_reads.values()]
    if (failed.length === 0) return
    this.failed_drafts.clear()
    this.failed_reads.clear()
    for (const patch of failed) this.enqueue(patch)
  }

  private async post(patch: FollowPatch, watch: Watch): Promise<PostResult> {
    try {
      if (patch.kind === 'read' && patch.lanes) {
        const entries = Object.entries(patch.lanes)
        let start = 0
        while (entries.length - start > follow_read_batch) {
          const lanes = Object.fromEntries(entries.slice(start, start + follow_read_batch))
          const part = await follow_write({ ...patch, lanes })
          if (!part.ok) return 'rejected'
          await part.arrayBuffer()
          if (this.watch !== watch) return 'sent'
          start += follow_read_batch
        }
        if (start > 0) patch = { ...patch, lanes: Object.fromEntries(entries.slice(start)) }
      }
      const since_epoch = this.state?.epoch
      const response = await follow_write(patch)
      if (!response.ok) return 'rejected'
      const data: unknown = await response.json()
      const state = (data as { state?: unknown } | null)?.state
      if (follow_state_valid(state)) {
        if (patch.kind === 'draft' && this.writing !== null) {
          this.writing.reply_epoch = state.epoch
        }
        if (watch === this.watch) this.ingest(state, since_epoch)
      }
      return 'sent'
    } catch {
      return 'lost'
    }
  }

  private poll(): void {
    const watch = this.watch
    if (!watch) return
    const poll = watch.poll
    if (poll.phase === 'reading' || poll.phase === 'restarting') {
      poll.phase = 'restarting'
      poll.owner.abort()
      return
    }
    if (poll.phase === 'waiting') window.clearTimeout(poll.timer)
    const owner = new AbortController()
    watch.poll = { phase: 'reading', owner }
    const began_ms = performance.now()
    void this.fetch_once(owner.signal).then((news) => {
      if (this.watch !== watch) return
      if (news) this.retry_failed()
      const waited_ms = performance.now() - began_ms
      const restart = watch.poll.phase === 'restarting'
      const pause_ms = restart || news ? 0 : poll_retry_ms - waited_ms
      const timer = window.setTimeout(() => this.poll(), Math.max(poll_pause_ms, pause_ms))
      watch.poll = { phase: 'waiting', timer }
    })
  }

  private async fetch_once(gone: AbortSignal): Promise<boolean> {
    const since = this.state?.version ?? null
    const since_epoch = this.state?.epoch
    if (window.document.hidden && since !== null) return false
    try {
      const response = await follow_read(since, gone, since_epoch)
      if (!response.ok || gone.aborted) return false
      const payload: unknown = await response.json()
      if (gone.aborted) return false
      if (
        since !== null && payload !== null && typeof payload === 'object' &&
        'unchanged' in payload && payload.unchanged === true &&
        'version' in payload && payload.version === since &&
        (!('epoch' in payload) || (payload as { epoch?: unknown }).epoch === since_epoch)
      ) return true
      if (!follow_state_valid(payload)) return false
      this.ingest(payload, since_epoch)
      return true
    } catch {
      return false
    }
  }

  private epoch_advance(prior: string | undefined, next: string | undefined, reset: boolean): void {
    if (prior !== undefined) {
      this.retired_epochs.add(prior)
      if (this.retired_epochs.size > retired_epochs_max) {
        const oldest = this.retired_epochs.values().next().value
        if (oldest !== undefined) this.retired_epochs.delete(oldest)
      }
    }
    assert(this.retired_epochs.size <= retired_epochs_max, 'retired follow epochs stay bounded')
    if (reset) {
      this.epoch_generation += 1
      this.rebase_drafts(next)
    }
    this.state = null
    this.applied_place_seq = 0
    this.applied_draft_seq.clear()
    this.uncertain_drafts.clear()
    this.cleared_drafts.clear()
    this.deferred = null
    this.remote_shown = false
  }

  private ingest(next: FollowState, since_epoch: string | undefined): void {
    if (next.epoch !== undefined && this.retired_epochs.has(next.epoch)) return
    if (this.state?.epoch !== undefined && next.epoch === undefined) {
      this.own_drafts_unconfirmed(next)
      return
    }
    const switching = this.state !== null && this.state.epoch !== next.epoch
    if (switching && this.state!.epoch !== since_epoch) return
    const initial = this.state === null
    if (switching) {
      const fresh_stamp = this.state!.epoch === undefined && this.state!.version === 0
      if (!fresh_stamp) this.own_drafts_unconfirmed(next)
      this.epoch_advance(this.state!.epoch, next.epoch, !fresh_stamp)
    } else if (this.state && next.version < this.state.version) {
      return
    }
    this.state = next
    this.clear_intents_settle(next)
    this.clear_landed_drafts(next)

    for (const listener of this.reads_listeners) listener(next.reads)

    for (const [key, entry] of Object.entries(next.drafts)) {
      const kind = delivery(entry, this.applied_draft_seq.get(key) ?? 0, this.writer)
      if (kind === 'stale') continue
      this.applied_draft_seq.set(key, entry.seq)
      const { board, chat } = draft_key_split(key)
      if (kind === 'echo') {
        if (initial) {
          for (const listener of this.own_draft_listeners) {
            listener({ board, chat, text: entry.text })
          }
        }
        continue
      }
      this.failed_drafts.delete(key)
      for (const listener of this.draft_listeners) {
        listener({ board, chat, text: entry.text }, initial)
      }
    }
    for (const key of this.applied_draft_seq.keys()) {
      if (!Object.hasOwn(next.drafts, key)) this.applied_draft_seq.delete(key)
    }
    assert(this.applied_draft_seq.size <= follow_drafts_max, 'draft sequences stay bounded')

    const kind = delivery(next.place, this.applied_place_seq, this.page_writer)
    if (kind === 'stale') return

    this.applied_place_seq = next.place.seq
    this.deferred =
      kind === 'remote' || this.remote_shown ? { place: next.place, initial } : null
    this.place_flush()
  }

  private place_flush(): void {
    if (!this.deferred || this.moving()) return
    const { place, initial } = this.deferred
    this.deferred = null
    this.remote_shown = place.writer !== this.page_writer
    for (const listener of this.place_listeners) listener(place, initial)
  }
}

export const follow_hub = new FollowHub()

const read_ticks = new Set<() => void>()

export function follow_reads_changed(): void {
  for (const listener of read_ticks) listener()
}

export function use_follow_reads_tick(): number {
  const [tick, tick_set] = useState(0)
  useEffect(() => {
    const bump = () => tick_set((count) => count + 1)
    read_ticks.add(bump)
    return () => {
      read_ticks.delete(bump)
    }
  }, [])
  return tick
}
