import { assert } from '../shared/assert'
import { chat_waiters_max } from '../shared/constants'
import { voice_container, type VoiceType } from '../shared/chat_voice'
import {
  hearer_fresh_ms,
  phrase_bytes_max,
  phrase_states,
  phrase_words,
  piece_valid,
  take_backlog_bytes_max,
  take_bytes_max,
  take_id_pattern,
  take_phrases_max,
  take_seconds_max,
  take_view_valid,
  take_live_quiet_ms,
  takes_kept_max,
  type Phrase,
  type Piece,
  type TakeNow,
  type TakeView,
} from '../shared/take'
import { elapsed_monotonic_ms, type Time } from '../shared/time'
import { text_code_points_max } from '../shared/whiteboard'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

const file = 'takes.state'

export const takes_file_bytes_max = 8 * 1024 * 1024

const takes_dropped_max = 256
const takes_guest_dropped_max = 4096

type Kept = Omit<Phrase, 'interim'> & {
  readonly type?: VoiceType

  readonly audio: readonly string[]

  readonly pieces: number
  readonly bytes: number
  readonly last: number
  readonly deaf: boolean
}
type Retired = { readonly id: string; readonly words: string }

type TakeKept = {
  readonly id: string
  readonly page: string
  readonly guest_id?: string | null
  readonly length_ms: number
  readonly stopped: boolean
  readonly phrases: readonly Kept[]
}

export type PieceOutcome = 'kept' | 'invalid' | 'gone' | 'stopped' | 'order' | 'full'

export type Hearing = {
  readonly take: string
  readonly phrase: number
  readonly pieces: number
  readonly whole: boolean
  readonly type: VoiceType
  readonly bytes: Uint8Array<ArrayBuffer>
}

export type TakeRead = {
  readonly id: string
  readonly page: string
  readonly seconds: number
  readonly phrases: readonly Omit<Phrase, 'interim'>[]
}

const key = (take: string, phrase: number) => `${take}/${phrase}`
const kept_bytes = (phrase: Kept) => phrase.audio.reduce((sum, piece) => sum + piece.length, 0)
const quiet = ({ type: _t, audio: _a, pieces: _p, bytes: _b, last: _l, deaf: _d, ...p }: Kept) =>
  p
const take_json_bytes = (take: TakeKept) => JSON.stringify(take.phrases.map(quiet)).length
const waiting_keys = (takes: readonly TakeKept[]) => {
  assert(takes.every((take) => take_id_pattern.test(take.id)), 'waiting sound is of named takes')
  return new Set(
    takes.flatMap((take) =>
      take.phrases.flatMap((phrase) => (phrase.audio.length > 0 ? [key(take.id, phrase.n)] : [])),
    ),
  )
}

function piece_placed(
  take: TakeKept,
  p: Piece,
  bytes: Uint8Array,
  hearing: boolean,
  guest_id: string | null,
) {
  assert(take.id === p.take, 'a piece is placed in its own take')
  const last = take.phrases.at(-1)
  const open = last?.state === 'open'

  if ((take.guest_id ?? null) !== guest_id) return 'invalid'

  if (take.stopped) return 'stopped'

  if (p.page !== take.page) return 'invalid'

  const again = last && p.phrase === last.n && p.piece === last.pieces - 1
  assert(!again || last !== undefined, 'only a piece that came is sent again')

  if (again && p.audio.length === last!.last && p.closed === !open) return 'kept'

  const begins = p.phrase === (last?.n ?? 0) + 1 && !open && p.piece === 0
  const goes_on = open && p.phrase === last!.n && p.piece === last!.pieces

  if (!begins && !goes_on) return 'order'

  const from_ms = begins ? (last?.end_ms ?? 0) : last!.start_ms

  if (begins ? p.start_ms < from_ms : p.start_ms !== from_ms || p.end_ms < last!.end_ms) {
    return 'order'
  }

  const phrase = phrase_grown(begins ? null : last!, p, bytes, hearing)

  if (typeof phrase === 'string') return phrase

  const phrases = begins ? [...take.phrases, phrase] : [...take.phrases.slice(0, -1), phrase]
  return { ...take, length_ms: Math.max(take.length_ms, p.end_ms), phrases }
}

function transcript_phase(take: TakeKept) {
  assert(take.phrases.length <= take_phrases_max, 'a take holds bounded phrases')
  if (!take.stopped) return 'recording'
  const pending = take.phrases.some((p) => p.state === 'open' || p.state === 'closed')
  assert(take.length_ms >= 0, 'a stopped take has its final duration')
  return pending ? 'waiting' : 'settled'
}

function phrase_grown(prior: Kept | null, p: Piece, bytes: Uint8Array, hearing: boolean) {
  assert(prior === null || prior.state === 'open', 'only a phrase being said grows')
  const first = prior === null || prior.bytes === 0
  const type = first && bytes.length > 0 ? voice_container(bytes) : prior?.type

  if (bytes.length > 0 && (type === null || type === undefined || (first && p.piece !== 0))) {
    return 'invalid'
  }

  const total = (prior?.bytes ?? 0) + bytes.length

  if (total > phrase_bytes_max) return 'full'

  const deaf = prior === null ? !hearing : prior.deaf
  const before = prior?.audio ?? []
  const audio = deaf || bytes.length === 0 ? before : [...before, p.audio]
  const waiting = audio.length > 0 ? 'closed' : total > 0 ? 'unheard' : 'silent'
  const grown: Kept = {
    n: p.phrase,
    start_ms: p.start_ms,
    end_ms: p.end_ms,
    ids: [...p.ids],
    ...(p.drawn_ms && { drawn_ms: p.drawn_ms }),
    ...(p.lasso && { lasso: p.lasso }),
    state: p.closed ? waiting : 'open',
    ...(type && { type }),
    audio,
    pieces: p.piece + 1,
    bytes: total,
    last: p.audio.length,
    deaf,
  }
  assert(grown.audio.length <= grown.pieces, 'no more sound is kept than came')
  return grown
}

function backlog_trimmed(takes: readonly TakeKept[], guest_id: string | null): TakeKept[] | null {
  let over = takes.flatMap((t) => t.phrases).reduce((sum, p) => sum + kept_bytes(p), 0)
  over -= Math.ceil(take_backlog_bytes_max / 3) * 4
  assert(takes.length <= takes_kept_max + 1, 'the takes are bounded')
  const trimmed = takes.map((take) => {
    const own = (take.guest_id ?? null) === guest_id
    const phrases = take.phrases.map((phrase): Kept => {
      if (over <= 0 || !own || phrase.audio.length === 0) return phrase

      over -= kept_bytes(phrase)
      const state = phrase.state === 'closed' ? 'unheard' : phrase.state
      return { ...phrase, audio: [], deaf: true, state }
    })
    return { ...take, phrases }
  })
  if (over > 0) return null
  return trimmed
}

function kept_valid(value: unknown): value is Kept {
  const p = value as Partial<Kept> | null
  assert(phrase_states.length === 5, 'a phrase stands in one of five places')

  if (p === null || typeof p !== 'object' || !Array.isArray(p.audio)) return false

  assert(Array.isArray(p.audio), 'kept sound is listed')
  return (
    p.audio.every((piece) => typeof piece === 'string') &&
    (p.audio.length === 0 || p.state === 'open' || p.state === 'closed') &&
    (p.audio.length === 0 || p.type !== undefined) &&
    Number.isSafeInteger(p.pieces) &&
    Number.isSafeInteger(p.bytes) &&
    Number.isSafeInteger(p.last) &&
    typeof p.deaf === 'boolean'
  )
}

function phrase_saved(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  const phrase = value as Partial<Kept>
  if (typeof phrase.text !== 'string') return value
  const words = phrase_words(phrase.text)
  assert(words === null || phrase_words(words) === words, 'cleaned words are kept as they are')
  assert(words === null || words.length > 0, 'cleaned words are words or none')
  if (words === phrase.text) return value
  if (words !== null) return { ...phrase, text: words }
  const { text: _text, ...rest } = phrase
  return phrase.state === 'heard' ? { ...rest, state: 'unheard' } : rest
}

function take_saved(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const take = value as Partial<TakeKept>
  if (!Array.isArray(take.phrases)) return value
  const phrases = take.phrases.map(phrase_saved)
  assert(phrases.length === take.phrases.length, 'cleaning keeps every saved phrase')
  assert(phrases.every((phrase) => phrase !== undefined), 'a saved phrase stays listed')
  return { ...take, phrases }
}

type DroppedGuest = { readonly id: string; readonly guest_id: string }

function takes_read(bytes: Uint8Array | null): {
  takes: TakeKept[]
  dropped: string[]
  retired: Retired[]
  dropped_guests: DroppedGuest[]
} {
  if (bytes === null) return { takes: [], dropped: [], retired: [], dropped_guests: [] }

  if (bytes.length > takes_file_bytes_max) throw new StorageError('Oversized takes file.')

  const decoded = envelope_decode(bytes, 'takes')

  if (!decoded.ok) throw new StorageError('Damaged takes file.')

  let saved: unknown

  try {
    saved = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
  } catch {
    throw new StorageError('Takes file is not JSON.')
  }

  const listed = (saved as { takes?: unknown } | null)?.takes

  if (!Array.isArray(listed) || listed.length > takes_kept_max) {
    throw new StorageError('Takes file lists no takes.')
  }

  const takes = listed.map(take_saved) as TakeKept[]

  const sound = takes.every(
    (take: TakeKept) =>
      take_view_valid({ ...take, phrases: take.phrases?.map?.(quiet), hearing: false, rev: 0 }) &&
      take.phrases.every(kept_valid),
  )

  if (!sound) throw new StorageError('Takes file holds a take that is not one.')

  const dropped: unknown = (saved as { dropped?: unknown } | null)?.dropped ?? []
  const known =
    Array.isArray(dropped) &&
    dropped.length <= takes_dropped_max &&
    dropped.every((id: unknown) => typeof id === 'string' && take_id_pattern.test(id))

  if (!known) throw new StorageError('Takes file lists takes let go that are not one.')

  const names = dropped as string[]
  const kept_words = retired_read(saved)
  const guests = dropped_guests_read(saved)
  assert(new Set(takes.map((take: TakeKept) => take.id)).size === takes.length, 'each take once')
  assert(new Set(names).size === names.length, 'each take let go once')
  return {
    takes: takes as TakeKept[], dropped: names, retired: kept_words, dropped_guests: guests,
  }
}

function retired_read(saved: unknown): Retired[] {
  const held: unknown = (saved as { retired?: unknown } | null)?.retired ?? []
  const settled =
    Array.isArray(held) &&
    held.length <= takes_dropped_max &&
    held.every((one: unknown) => {
      if (one === null || typeof one !== 'object') return false
      const { id, words } = one as { id?: unknown; words?: unknown }
      return (
        typeof id === 'string' &&
        typeof words === 'string' &&
        take_id_pattern.test(id) &&
        [...words].length <= text_code_points_max
      )
    })
  if (!settled) throw new StorageError('Takes file lists words kept that are not words.')
  const kept_words = held as Retired[]
  assert(new Set(kept_words.map((one: Retired) => one.id)).size === kept_words.length,
    'each take kept for its words once')
  return kept_words
}

function dropped_guests_read(saved: unknown): DroppedGuest[] {
  const senders: unknown = (saved as { dropped_guests?: unknown } | null)?.dropped_guests ?? []
  const owned =
    Array.isArray(senders) &&
    senders.length <= takes_guest_dropped_max &&
    senders.every((one: unknown) => {
      if (one === null || typeof one !== 'object' || Array.isArray(one)) return false
      const { id, guest_id } = one as { id?: unknown; guest_id?: unknown }
      return typeof id === 'string' && take_id_pattern.test(id) &&
        typeof guest_id === 'string' && guest_id.length > 0
    })
  if (!owned) throw new StorageError('Takes file lists a guest take that is not one.')
  const guests = senders as DroppedGuest[]
  assert(new Set(guests.map((one) => one.id)).size === guests.length,
    'a guest take let go is listed once')
  return guests
}

function said_of(take: TakeKept): string {
  const worded = take.phrases.every((p) => p.state !== 'heard' || p.text !== undefined)
  assert(worded, 'a phrase heard has its words')
  return take.phrases.flatMap((p) => (p.text === undefined ? [] : [p.text])).join(' ')
}

const said_kept = (words: string): string => {
  const all = [...words]
  const kept = all.length <= text_code_points_max
    ? words
    : `${all.slice(0, text_code_points_max - 1).join('').trimEnd()}…`
  assert([...kept].length <= text_code_points_max, 'the words of a take let go fit a request')
  return kept
}

type Delivery = {
  phase: 'provisional' | 'whole_offered'
  pieces: number
  interim?: string
}

export class BoardTakes {
  private takes: readonly TakeKept[] | null = null

  private readonly delivered = new Map<string, Delivery>()
  private hearer_seen_ms = Number.NEGATIVE_INFINITY
  private readonly watchers = new Set<() => void>()

  private readonly pieced_ms = new Map<string, number>()
  private dropped = new Set<string>()
  private retired = new Map<string, string>()
  private dropped_guests = new Map<string, string>()
  private rev: number

  constructor(
    private readonly disk: Disk,
    private readonly time: Time,
    private readonly retained?: () => Iterable<string>,
  ) {
    this.rev = Math.max(0, Math.floor(time.now_ms()))
    assert(Number.isSafeInteger(this.rev), 'changes are counted exactly')
  }

  private load(): readonly TakeKept[] {
    if (this.takes === null) {
      const saved = takes_read(this.disk.read(file))
      this.takes = saved.takes
      this.dropped = new Set(saved.dropped)
      this.retired = new Map(saved.retired.map((held) => [held.id, held.words]))
      this.dropped_guests = new Map(saved.dropped_guests.map((one) => [one.id, one.guest_id]))
      assert(this.dropped_guests.size <= takes_guest_dropped_max, 'guest senders are bounded')
      const waiting = waiting_keys(saved.takes)

      for (const name of this.delivered.keys()) {
        if (!waiting.has(name)) this.delivered.delete(name)
      }

      for (const id of [...this.pieced_ms.keys()]) {
        if (!saved.takes.some((take) => take.id === id)) this.pieced_ms.delete(id)
      }

      assert(
        [...this.delivered.keys()].every((name) => waiting.has(name)),
        'words so far are kept only for sound waiting to be heard',
      )
    }

    assert(this.takes.length <= takes_kept_max, 'a board keeps a few takes')
    assert(this.takes.every((take) => take_id_pattern.test(take.id)), 'a take has its id')
    return this.takes
  }

  private commit(
    next: readonly TakeKept[],
    pieced?: { id: string; elapsed_ms: number },
    retire?: string,
  ): void {
    assert(next.length <= takes_kept_max, 'a board keeps a few takes')
    const leaving = retire === undefined
      ? undefined
      : this.load().find((take) => take.id === retire)
    const dropped = retire === undefined ? this.dropped : this.dropped_next(retire)
    const guests = this.dropped_guests_next(retire, leaving)
    const retired = this.retired_next(leaving)
    const saved = {
      takes: next,
      ...(dropped.size > 0 && { dropped: [...dropped] }),
      ...(guests.size > 0 && {
        dropped_guests: [...guests].map(([id, guest_id]) => ({ id, guest_id })),
      }),
      ...(retired.size > 0 && {
        retired: [...retired].map(([id, words]) => ({ id, words })),
      }),
    }
    const payload = new TextEncoder().encode(JSON.stringify(saved))
    assert(payload.length <= takes_file_bytes_max - 1024, 'the takes fit their file')
    try {
      this.disk.write_atomic(file, envelope_encode({ kind: 'takes', label: '-', payload }))
    } catch (error) {
      this.takes = null
      throw error
    }
    this.takes = next
    this.dropped = dropped
    this.dropped_guests = guests
    this.retired = retired
    if (pieced !== undefined) this.pieced_ms.set(pieced.id, pieced.elapsed_ms)
    const waiting = waiting_keys(next)

    for (const name of this.delivered.keys()) {
      if (!waiting.has(name)) this.delivered.delete(name)
    }

    for (const id of [...this.pieced_ms.keys()]) {
      if (!next.some((take) => take.id === id)) this.pieced_ms.delete(id)
    }

    this.changed()
  }

  private hearing(): boolean {
    const since_ms = elapsed_monotonic_ms(this.time) - this.hearer_seen_ms
    assert(hearer_fresh_ms > 0, 'a listener is fresh for a while')
    assert(!Number.isNaN(since_ms), 'the clock reads a time')
    return since_ms <= hearer_fresh_ms
  }

  private retired_next(leaving: TakeKept | undefined): Map<string, string> {
    const needed = this.retained === undefined ? new Set<string>() : new Set(this.retained())
    assert(needed.size <= takes_dropped_max, 'the takes a message waits on are a bounded few')
    const next = new Map<string, string>()

    for (const [id, words] of this.retired) {
      if (needed.has(id)) next.set(id, words)
    }

    if (
      leaving !== undefined &&
      needed.has(leaving.id) &&
      transcript_phase(leaving) === 'settled'
    ) {
      next.set(leaving.id, said_kept(said_of(leaving)))
    }

    assert(next.size <= needed.size, 'words are kept only while a message waits on them')
    return next
  }

  private dropped_guests_next(
    retire: string | undefined, leaving: TakeKept | undefined,
  ): Map<string, string> {
    assert(retire === undefined || take_id_pattern.test(retire), 'a sender names its take')
    const next = new Map(this.dropped_guests)
    if (retire !== undefined && leaving !== undefined && leaving.guest_id != null) {
      next.set(retire, leaving.guest_id)
    }
    if (next.size > takes_guest_dropped_max) {
      const oldest = next.keys().next()
      assert(!oldest.done, 'the oldest sender is named')
      next.delete(oldest.value)
    }
    assert(next.size <= takes_guest_dropped_max, 'guest senders hold their bound')
    return next
  }

  gone_for_guest(id: string, guest_id: string): boolean {
    assert(typeof id === 'string' && guest_id.length > 0, 'a gone take names its guest')
    const held = this.load().some((take) => take.id === id)
    const sender = this.dropped_guests.get(id)
    assert(sender === undefined || take_id_pattern.test(id), 'a sender names its take')
    return !held && sender === guest_id
  }

  private dropped_next(id: string): Set<string> {
    assert(take_id_pattern.test(id), 'a take let go has its id')
    assert(this.dropped.size <= takes_dropped_max, 'the takes let go are bounded')
    const next = new Set(this.dropped)
    next.delete(id)
    const oldest = next.values().next()
    if (next.size === takes_dropped_max && !oldest.done) next.delete(oldest.value)
    next.add(id)
    assert(next.size <= takes_dropped_max, 'the takes let go hold their bound')
    return next
  }

  piece(value: unknown, guest_id: string | null = null): PieceOutcome {
    if (!piece_valid(value)) return 'invalid'

    const bytes = Buffer.from(value.audio, 'base64')

    if (bytes.toString('base64') !== value.audio) return 'invalid'

    const takes = this.load()
    const at = takes.findIndex((take) => take.id === value.take)
    const begun = value.phrase === 1 && value.piece === 0

    if (at < 0 && (this.dropped.has(value.take) || !begun)) return 'gone'

    const fresh = {
      id: value.take,
      page: value.page,
      guest_id,
      length_ms: 0,
      stopped: false,
      phrases: [],
    }
    const placed = piece_placed(takes[at] ?? fresh, value, bytes, this.hearing(), guest_id)

    if (typeof placed === 'string') return placed

    if (placed.phrases.length > take_phrases_max || take_json_bytes(placed) > take_bytes_max) {
      return 'full'
    }

    const full = at < 0 && takes.length >= takes_kept_max
    const evict = full ? takes.findIndex((take) => (take.guest_id ?? null) === guest_id) : -1
    if (full && evict < 0) return 'full'
    const others = at < 0 ? takes.filter((_, i) => i !== evict).slice(-(takes_kept_max - 1)) : takes
    const next = at < 0 ? [...others, placed] : takes.map((take, i) => (i === at ? placed : take))
    assert(next.filter((take) => take.id === value.take).length === 1, 'the take is kept once')
    const trimmed = backlog_trimmed(next, guest_id)
    if (trimmed === null) return 'full'
    const pushed_out = full ? takes[evict]!.id : undefined
    this.commit(
      trimmed,
      { id: value.take, elapsed_ms: elapsed_monotonic_ms(this.time) },
      pushed_out,
    )
    return 'kept'
  }

  stop(id: string, length_ms: number, guest_id: string | null = null): 'kept' | 'gone' | 'invalid' {
    assert(typeof id === 'string', 'a take is named')
    const limit_ms = take_seconds_max * 1000

    if (!take_id_pattern.test(id) || !Number.isSafeInteger(length_ms)) return 'invalid'

    if (length_ms < 0 || length_ms > limit_ms) return 'invalid'

    const takes = this.load()
    const take = takes.find((candidate) => candidate.id === id)

    if (take === undefined) return 'gone'

    if ((take.guest_id ?? null) !== guest_id) return 'invalid'

    if (take.stopped) return 'kept'

    const phrases = take.phrases.map((phrase): Kept => {
      if (phrase.state !== 'open') return phrase

      const state = phrase.audio.length > 0 ? 'closed' : phrase.bytes > 0 ? 'unheard' : 'silent'
      return { ...phrase, state }
    })
    const length = Math.max(take.length_ms, length_ms)
    const stopped = { ...take, phrases, stopped: true, length_ms: length }
    assert(stopped.phrases.every((phrase) => phrase.state !== 'open'), 'a stopped take is said')
    this.commit(takes.map((candidate) => (candidate.id === id ? stopped : candidate)))
    return 'kept'
  }

  drop(id: string, guest_id: string | null = null): 'kept' | 'invalid' {
    assert(typeof id === 'string', 'a take is named')

    if (!take_id_pattern.test(id)) return 'invalid'

    const takes = this.load()
    const taken = takes.find((take) => take.id === id)

    if (taken !== undefined && (taken.guest_id ?? null) !== guest_id) return 'invalid'

    const rest = takes.filter((take) => take.id !== id)
    assert(rest.length >= takes.length - 1, 'one take is let go')

    this.commit(rest, undefined, id)

    return 'kept'
  }

  view(id: string, guest_id?: string | null): TakeView | null {
    const take = this.load().find((candidate) => candidate.id === id)

    if (take === undefined || (guest_id != null && (take.guest_id ?? null) !== guest_id)) {
      return null
    }

    const phrases = take.phrases.map((phrase) => {
      const interim = this.delivered.get(key(take.id, phrase.n))?.interim
      return { ...quiet(phrase), ...(interim !== undefined && { interim }) }
    })
    const { page, length_ms, stopped } = take
    const view = { id, page, length_ms, stopped, hearing: this.hearing(), rev: this.rev, phrases }
    assert(take_view_valid(view), 'the board serves only what a page accepts')
    assert(view.phrases.length === take.phrases.length, 'every phrase is shown')
    return view
  }

  said(id: string): string | null {
    const take = this.load().find((candidate) => candidate.id === id)

    if (take === undefined) return this.retired.get(id) ?? null

    if (transcript_phase(take) !== 'settled') return null

    return said_of(take)
  }

  now(guest_id?: string | null): TakeNow {
    const now_ms = elapsed_monotonic_ms(this.time)
    const recording = this.load().filter((take) => {
      if (guest_id != null && (take.guest_id ?? null) !== guest_id) return false
      const since_ms = now_ms - (this.pieced_ms.get(take.id) ?? Number.NEGATIVE_INFINITY)
      assert(since_ms >= 0, 'a piece already received is in the past')
      const phase = take.stopped ? 'stopped' : since_ms <= take_live_quiet_ms ? 'live' : 'quiet'
      return phase === 'live'
    })
    const newest = recording.at(-1)
    const take = newest === undefined ? null : this.view(newest.id, guest_id)
    assert(take === null || !take.stopped, 'a take being recorded has not stopped')
    assert(this.pieced_ms.size <= takes_kept_max, 'only kept takes are timed')
    return { rev: this.rev, take }
  }

  read(id: string): TakeRead | null {
    const take = this.load().find((candidate) => candidate.id === id)

    if (take === undefined) return null

    const read = ({ n, start_ms, end_ms, ids, state, drawn_ms, lasso, text }: Kept) => ({
      n,
      start_ms,
      end_ms,
      ids,
      state,
      ...(drawn_ms && { drawn_ms }),
      ...(lasso && { lasso }),
      ...(text !== undefined && { text }),
    })
    const phrases = take.phrases.map(read)
    assert(phrases.every((phrase, index) => phrase.n === index + 1), 'phrases are in order')
    assert(take.length_ms >= 0, 'a take has a length')
    return { id, page: take.page, seconds: Math.round(take.length_ms / 100) / 10, phrases }
  }

  hear_next(): Hearing | null {
    this.hearer_seen_ms = elapsed_monotonic_ms(this.time)

    for (const take of this.load()) {
      for (const phrase of take.phrases) {
        const name = key(take.id, phrase.n)
        const prior = this.delivered.get(name)
        const heard = prior?.pieces ?? 0
        const whole = phrase.state === 'closed'

        if (phrase.audio.length === 0 || (!whole && phrase.audio.length <= heard)) continue

        assert(phrase.type !== undefined, 'kept sound is of a known kind')
        assert(phrase.state === 'open' || whole, 'only a waiting phrase keeps sound')
        const sound = phrase.audio.map((piece) => Buffer.from(piece, 'base64'))
        const bytes = new Uint8Array(Buffer.concat(sound))
        const pieces = phrase.audio.length

        if (whole) {
          this.delivered.set(name, { ...prior, phase: 'whole_offered', pieces: heard })
        }

        return { take: take.id, phrase: phrase.n, pieces, whole, type: phrase.type, bytes }
      }
    }

    return null
  }

  heard(
    id: string,
    n: number,
    pieces: number,
    raw: string,
    whole?: boolean,
  ): 'kept' | 'gone' | 'invalid' {
    assert(typeof raw === 'string', 'what was heard is text')
    assert(
      whole === undefined || typeof whole === 'boolean',
      'the listener says whether it heard the whole',
    )

    if (!take_id_pattern.test(id) || !Number.isSafeInteger(n) || !Number.isSafeInteger(pieces)) {
      return 'invalid'
    }

    const takes = this.load()
    const take = takes.find((candidate) => candidate.id === id)
    const phrase = take?.phrases[n - 1]

    if (take === undefined || phrase === undefined) return 'gone'

    if (phrase.audio.length === 0 || pieces < 1 || pieces > phrase.audio.length) return 'kept'

    const words = phrase_words(raw)
    assert(phrase.state === 'open' || phrase.state === 'closed', 'a waiting phrase is heard')

    const name = key(id, n)
    const prior = this.delivered.get(name)
    if (whole === true && prior?.phase === 'whole_offered' && pieces === phrase.audio.length) {
      assert(phrase.state === 'closed', 'only a phrase that has ended is given as whole')
      const settled: Kept = {
        ...phrase,
        audio: [],
        state: words === null ? 'unheard' : 'heard',
        ...(words !== null && { text: words }),
      }
      const phrases = take.phrases.map((p) => (p.n === n ? settled : p))
      this.commit(takes.map((t) => (t.id === id ? { ...take, phrases } : t)))
      return 'kept'
    }

    const phase = prior?.phase ?? 'provisional'
    this.delivered.set(name, { phase, pieces, interim: words ?? prior?.interim })

    this.changed()
    return 'kept'
  }

  watch(wake: () => void): (() => void) | null {
    assert(typeof wake === 'function', 'a watcher is told by a call')
    assert(this.watchers.size <= chat_waiters_max, 'watchers are bounded')

    if (this.watchers.size === chat_waiters_max) return null

    this.watchers.add(wake)
    return () => void this.watchers.delete(wake)
  }

  private changed(): void {
    assert(this.watchers.size <= chat_waiters_max, 'watchers are bounded')
    this.rev += 1
    const told = [...this.watchers]
    this.watchers.clear()

    for (const wake of told) wake()

    assert(Number.isSafeInteger(this.rev), 'changes are counted exactly')
  }
}
