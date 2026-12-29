import { assert } from './assert'
import { board_id_pattern } from './board_session'

export const take_seconds_max = 30 * 60
export const phrase_seconds_max = 20
export const take_phrases_max = 600
export const phrase_ids_max = 64
export const phrase_lassos_max = 64
export const lasso_points_max = 16
export const phrase_words_code_points_max = 600

export const piece_bytes_max = 96 * 1024
export const phrase_bytes_max = 640 * 1024
export const phrase_pieces_max = 48
export const piece_base64_max = Math.ceil(piece_bytes_max / 3) * 4

export const take_bytes_max = 512 * 1024

export const takes_kept_max = 8
export const take_backlog_bytes_max = 2 * 1024 * 1024

export const hearer_fresh_ms = 30_000

export const speech_level_min = 0.2
export const speech_run_seconds_min = 0.15
export const pause_seconds = 0.9
export const hand_rest_seconds = 0.6
export const pause_undrawn_seconds = 2
export const phrase_seconds_long = 12
export const quiet_restart_seconds = 6

export const lead_in_seconds = 3
export const lead_wait_seconds = 1

export const takes_held_max = 4

export const take_id_pattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/
const shape_id_pattern = /^shape:[\w.-]{1,128}$/
export const page_id_pattern = /^page:[\w.-]{1,128}$/
const controls = /[\x00-\x1f\x7f-\x9f\p{Bidi_Control}\u{e0000}-\u{e007f}\ud800-\udfff]+/gu

export const phrase_states = ['open', 'closed', 'heard', 'unheard', 'silent'] as const
export type PhraseState = (typeof phrase_states)[number]

export type DrawnMs = readonly [number, number]

export type LassoStroke = {
  readonly points: readonly (readonly [number, number])[]
  readonly hits: readonly number[]
  readonly crossed: number
}

export type Phrase = {
  readonly n: number
  readonly start_ms: number
  readonly end_ms: number
  readonly ids: readonly string[]

  readonly drawn_ms?: readonly DrawnMs[]
  readonly lasso?: readonly LassoStroke[]
  readonly state: PhraseState
  readonly text?: string

  readonly interim?: string
}

export type TakeView = {
  readonly id: string
  readonly page: string
  readonly length_ms: number
  readonly stopped: boolean
  readonly hearing: boolean
  readonly rev: number
  readonly phrases: readonly Phrase[]
}

export type Piece = {
  readonly take: string
  readonly page: string
  readonly phrase: number
  readonly piece: number
  readonly start_ms: number
  readonly end_ms: number
  readonly ids: readonly string[]
  readonly drawn_ms?: readonly DrawnMs[]
  readonly lasso?: readonly LassoStroke[]
  readonly closed: boolean
  readonly audio: string
}

export type Cut = 'go' | 'pause' | 'limit' | 'quiet'

export function speech_of(levels: readonly number[], per_second: number): boolean[] {
  assert(Number.isInteger(per_second) && per_second > 0, 'loudness is sampled at a known rate')
  assert(levels.every((level) => level >= 0 && level <= 1), 'loudness is from 0 to 1')
  const run_min = Math.max(1, Math.round(speech_run_seconds_min * per_second))
  const speech = levels.map(() => false)
  let begun = 0

  for (let index = 0; index <= levels.length; index += 1) {
    if (index < levels.length && levels[index]! >= speech_level_min) continue

    if (index - begun >= run_min) speech.fill(true, begun, index)

    begun = index + 1
  }

  return speech
}

export function phrase_cut(
  levels: readonly number[],
  per_second: number,
  hand: number | null,
): Cut {
  const speech = speech_of(levels, per_second)
  const last = speech.lastIndexOf(true)
  const quiet = levels.length - 1 - last
  assert(quiet >= 0 && quiet <= levels.length, 'the quiet since the last word is of this sound')
  assert(speech.length === levels.length, 'every sample is speech or it is not')

  if (last < 0) return levels.length >= quiet_restart_seconds * per_second ? 'quiet' : 'go'

  if (levels.length >= phrase_seconds_max * per_second) return 'limit'

  const long = levels.length >= phrase_seconds_long * per_second

  if (!long && hand !== null && hand < hand_rest_seconds) return 'go'

  const pause = long || hand !== null ? pause_seconds : pause_undrawn_seconds
  return quiet >= pause * per_second ? 'pause' : 'go'
}

export function lead_parted(
  levels: readonly number[],
  per_second: number,
  hand_at: number,
): boolean {
  assert(hand_at >= 0 && hand_at <= levels.length, 'the hand came in during this sound')
  const first = speech_of(levels, per_second).indexOf(true)

  if (first < 0 || hand_at - first < lead_in_seconds * per_second) return false

  const waited = levels.length - hand_at >= lead_wait_seconds * per_second
  return waited || (levels.at(-1) ?? 0) < speech_level_min
}

export const phrase_spoken = (levels: readonly number[], per_second: number) =>
  speech_of(levels, per_second).includes(true)

export function phrase_words(raw: string): string | null {
  assert(typeof raw === 'string', 'what was heard is text')
  const plain = raw.replace(controls, ' ').replace(/\s+/gu, ' ').trim()
  const characters = [...plain]
  const words = characters.length <= phrase_words_code_points_max
    ? plain
    : `${characters.slice(0, phrase_words_code_points_max - 1).join('').trimEnd()}…`
  assert([...words].length <= phrase_words_code_points_max, 'a phrase is bounded')
  return words === '' ? null : words
}

const whole = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max

export function ids_valid(ids: unknown): ids is string[] {
  if (!Array.isArray(ids) || ids.length > phrase_ids_max) return false

  assert(ids.length <= phrase_ids_max, 'a phrase names a bounded number of shapes')
  assert(shape_id_pattern.test('shape:a'), 'a shape id is a shape id')
  return ids.every(
    (id, index) =>
      typeof id === 'string' && shape_id_pattern.test(id) && (index === 0 || ids[index - 1] < id),
  )
}

const take_ms_max = take_seconds_max * 1000

function drawn_valid(drawn: unknown, ids: unknown): boolean {
  assert(take_ms_max > 0, 'a take has a length')

  if (drawn === undefined) return true

  if (!Array.isArray(drawn) || !Array.isArray(ids) || drawn.length !== ids.length) return false

  assert(drawn.length === ids.length, 'each shape has its own times')
  return drawn.every(
    (ms) =>
      Array.isArray(ms) &&
      ms.length === 2 &&
      whole(ms[0], 0, take_ms_max) &&
      whole(ms[1], ms[0], take_ms_max),
  )
}

function lasso_valid(lasso: unknown, ids: readonly string[]): boolean {
  if (lasso === undefined) return true
  if (!Array.isArray(lasso) || !whole(lasso.length, 1, phrase_lassos_max)) return false

  assert(ids.length <= phrase_ids_max, 'stroke references are bounded by the selection')
  assert(lasso_points_max >= 2, 'both ends of a stroke fit')
  return lasso.every((stroke) => {
    if (!stroke || typeof stroke !== 'object' || Object.keys(stroke).length !== 3) return false
    const { points, hits, crossed } = stroke as LassoStroke
    return (
      Array.isArray(hits) &&
      hits.length <= ids.length &&
      whole(crossed, 0, hits.length) &&
      hits.every((hit) => whole(hit, 0, ids.length - 1)) &&
      new Set(hits).size === hits.length &&
      Array.isArray(points) &&
      whole(points.length, 1, lasso_points_max) &&
      points.every((pair) =>
        Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite),
      )
    )
  })
}

export function piece_valid(value: unknown): value is Piece {
  const p = value as Partial<Piece> | null
  assert(value !== undefined, 'a piece to check is given')
  assert(piece_base64_max % 4 === 0, 'base64 is whole in fours')

  if (p === null || typeof p !== 'object') return false

  const fields = 9 + Number(p.drawn_ms !== undefined) + Number(p.lasso !== undefined)
  if (Object.keys(p).length !== fields) return false

  return (
    typeof p.take === 'string' &&
    take_id_pattern.test(p.take) &&
    typeof p.page === 'string' &&
    page_id_pattern.test(p.page) &&
    whole(p.phrase, 1, take_phrases_max) &&
    whole(p.piece, 0, phrase_pieces_max - 1) &&
    whole(p.start_ms, 0, take_ms_max) &&
    whole(p.end_ms, p.start_ms as number, take_ms_max) &&
    ids_valid(p.ids) &&
    drawn_valid(p.drawn_ms, p.ids) &&
    lasso_valid(p.lasso, p.ids) &&
    typeof p.closed === 'boolean' &&
    typeof p.audio === 'string' &&
    p.audio.length <= piece_base64_max &&
    /^[A-Za-z0-9+/]*={0,2}$/.test(p.audio) &&
    p.audio.length % 4 === 0
  )
}

function phrase_valid(value: unknown, n: number, from_ms: number): value is Phrase {
  const p = value as Partial<Phrase> | null
  assert(n >= 1 && from_ms >= 0, 'a phrase has a place in its take')

  if (p === null || typeof p !== 'object') return false

  const said = (words: unknown) =>
    typeof words === 'string' && words !== '' && phrase_words(words) === words
  assert(!said(''), 'no words are not words')
  return (
    p.n === n &&
    whole(p.start_ms, from_ms, take_ms_max) &&
    whole(p.end_ms, p.start_ms as number, take_ms_max) &&
    ids_valid(p.ids) &&
    drawn_valid(p.drawn_ms, p.ids) &&
    lasso_valid(p.lasso, p.ids) &&
    phrase_states.includes(p.state as PhraseState) &&
    (p.text === undefined ? p.state !== 'heard' : p.state === 'heard' && said(p.text)) &&
    (p.interim === undefined || ((p.state === 'open' || p.state === 'closed') && said(p.interim)))
  )
}

export function take_view_valid(value: unknown, session?: string): value is TakeView {
  const v = value as Partial<TakeView> | null
  assert(session === undefined || board_id_pattern.test(session), 'a take is of a board')

  if (v === null || typeof v !== 'object' || !Array.isArray(v.phrases)) return false

  assert(Array.isArray(v.phrases), 'the phrases are listed')
  const { phrases } = v
  return (
    typeof v.id === 'string' &&
    take_id_pattern.test(v.id) &&
    typeof v.page === 'string' &&
    page_id_pattern.test(v.page) &&
    whole(v.length_ms, 0, take_ms_max) &&
    typeof v.stopped === 'boolean' &&
    typeof v.hearing === 'boolean' &&
    whole(v.rev, 0, Number.MAX_SAFE_INTEGER) &&
    phrases.length <= take_phrases_max &&
    phrases.every((p, i) => phrase_valid(p, i + 1, i === 0 ? 0 : (phrases[i - 1]!.end_ms ?? 0)))
  )
}

export const take_live_quiet_ms = 5 * 60_000

export type TakeNow = { readonly rev: number; readonly take: TakeView | null }

export function take_now_valid(value: unknown, session?: string): value is TakeNow {
  const v = value as Partial<TakeNow> | null

  if (v === null || typeof v !== 'object' || !whole(v.rev, 0, Number.MAX_SAFE_INTEGER)) return false

  return v.take === null || (take_view_valid(v.take, session) && !v.take.stopped)
}

const take_line = /^(?:@[^\n]{1,64} )?Talked while sketching: take ([\da-f-]{36})$/
const take_line_next = /^Talked while sketching: take ([\da-f-]{36})$/

export function takes_text(ids: readonly string[], words = ''): string {
  assert(ids.length >= 1 && ids.length <= takes_held_max, 'a message sends a bounded few takes')
  assert(ids.every((id) => take_id_pattern.test(id)), 'a take is named by its id')
  const lines = ids.map((id) => `Talked while sketching: take ${id}`).join('\n')
  const text = words.trim() === '' ? lines : `${lines}\n\n${words.trim()}`
  assert(takes_named(text).join() === ids.join(), 'written takes are read back')
  return text
}

export const take_text = (id: string, words = '') => takes_text([id], words)

export function takes_named(text: string | null | undefined): string[] {
  const lines = (text ?? '').split('\n')
  const ids: string[] = []

  for (const line of lines.slice(0, takes_held_max)) {
    const id = (ids.length === 0 ? take_line : take_line_next).exec(line)?.[1]

    if (id === undefined || !take_id_pattern.test(id) || ids.includes(id)) break

    ids.push(id)
  }

  assert(ids.length <= takes_held_max, 'a message names a bounded few takes')
  assert(ids.length <= lines.length, 'each take has its own line')
  return ids
}

export const take_named = (text: string | null | undefined): string | null =>
  takes_named(text)[0] ?? null

export function take_words(text: string): string {
  const count = takes_named(text).length
  assert(count > 0, 'only a take has words under its line')
  const rest = text.split('\n').slice(count).join('\n').trim()
  assert(rest.length < text.length, 'the words are the rest of the message')
  return rest
}
