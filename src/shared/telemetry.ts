// Tap telemetry: what the person presses and where, told only to their own Mac, so an agent can
// find where the app is in their way (asked 2026-12-16, on for everyone and never behind a flag,
// by the person's own word). A record names a control and a screen, never what was typed, said,
// drawn or written in a message. The page sends records in batches (client/telemetry.ts); the
// Mac keeps them a day to a file in data/telemetry (server/telemetry_store.ts); `yink
// telemetry-summary` reads them back.

import { assert } from './assert'
import { board_id_pattern } from './board_session'

export const telemetry_path = '/api/telemetry'

// What one batch may hold: in records, and in bytes as sent. A batch is under a page's keepalive
// allowance of 64 KiB, so it still goes as the page is hidden.
export const telemetry_batch_records_max = 100
export const telemetry_body_bytes_max = 32 * 1024

// The longest word a record carries: a control's name, a screen, a sheet.
export const telemetry_word_length_max = 48

export const telemetry_events = ['tap', 'screen', 'load', 'dropped', 'storage'] as const
export type TelemetryEventKind = (typeof telemetry_events)[number]

export const telemetry_devices = ['ipad', 'phone', 'mac', 'other'] as const
export type TelemetryDevice = (typeof telemetry_devices)[number]

export type TelemetryRecord = {
  // When, on the page's clock, in ms since the epoch.
  readonly t: number
  readonly ev: TelemetryEventKind

  // The page load it came from: one per opening of the app, to follow one sitting.
  readonly page: string
  readonly dev: TelemetryDevice

  // Where: 'home/overview', 'home/todo', 'home/workflows', 'board', 'settings', 'packs',
  // 'project/overview'...; the sheet or dialog on top, if any; the board, when on one.
  readonly scr: string
  readonly sheet?: string
  readonly board?: string

  // A tap: the control's stable name, its kind (a button's kind, or its role) and its component.
  readonly name?: string
  readonly kind?: string
  readonly comp?: string

  // A change of screen: the screen left; and the ms spent on it. A load: ms until Home showed
  // its data. Dropped: how many records the page could not keep. Storage: what a full device
  // refused (`name`), what takes the most of its room (`from`), and how many characters (`n`).
  readonly from?: string
  readonly ms?: number
  readonly n?: number
}

export type TelemetryBatch = {
  readonly records: readonly TelemetryRecord[]
  readonly dropped: number
}

const word_pattern = /^[^\u0000-\u001f\u007f]*$/
const page_pattern = /^[0-9a-f]{8}$/
const words = ['scr', 'sheet', 'name', 'kind', 'comp', 'from'] as const
const counts = ['ms', 'n'] as const

// The largest count a record carries: a day, in ms.
const count_max = 24 * 60 * 60 * 1000

// A page whose clock is further from the Mac's than this is given the Mac's time.
const clock_skew_ms_max = 24 * 60 * 60 * 1000

// A word as kept: one line, of printable characters, no longer than the most a record carries.
export function telemetry_word(text: string): string {
  const one = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  const word = one.slice(0, telemetry_word_length_max).trim()
  assert(word.length <= telemetry_word_length_max, 'a word is bounded')
  assert(word_pattern.test(word), 'a word is one printable line')
  return word
}

// One record as sent, kept only as far as it is a record: known fields of the right shape, and
// nothing else. Null where it is not one.
export function telemetry_record_parse(value: unknown, now_ms: number): TelemetryRecord | null {
  assert(Number.isFinite(now_ms) && now_ms > 0, 'the Mac has a clock')

  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const sent = value as Record<string, unknown>
  const ev = telemetry_events.find((one) => one === sent.ev)
  const dev = telemetry_devices.find((one) => one === sent.dev)
  const page = typeof sent.page === 'string' && page_pattern.test(sent.page) ? sent.page : null

  if (ev === undefined || dev === undefined || page === null) return null

  const t = typeof sent.t === 'number' && Math.abs(sent.t - now_ms) <= clock_skew_ms_max
    ? Math.round(sent.t) : now_ms
  const kept: Record<string, unknown> = { t, ev, page, dev, scr: '' }

  for (const field of words) {
    const word = sent[field]

    if (word === undefined) continue

    if (typeof word !== 'string' || word.length > telemetry_word_length_max) return null

    kept[field] = telemetry_word(word)
  }

  for (const field of counts) {
    const count = sent[field]

    if (count === undefined) continue

    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return null

    kept[field] = Math.min(Math.round(count), count_max)
  }

  if (sent.board !== undefined) {
    if (typeof sent.board !== 'string' || !board_id_pattern.test(sent.board)) return null

    kept.board = sent.board
  }

  assert(typeof kept.scr === 'string', 'a record names its screen, if only as none')
  return kept as TelemetryRecord
}

// A batch as sent, or why it is not one. Records not of the right shape are counted as dropped.
export function telemetry_batch_parse(value: unknown, now_ms: number): TelemetryBatch | string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'A telemetry batch is one JSON object.'
  }

  const { records, dropped } = value as { records?: unknown; dropped?: unknown }

  if (!Array.isArray(records)) return 'A telemetry batch has a list of records.'

  if (records.length > telemetry_batch_records_max) {
    return `A telemetry batch holds at most ${telemetry_batch_records_max} records.`
  }

  const sent_dropped =
    typeof dropped === 'number' && Number.isInteger(dropped) && dropped >= 0 ? dropped : 0
  const kept: TelemetryRecord[] = []

  for (const one of records) {
    const record = telemetry_record_parse(one, now_ms)

    if (record !== null) kept.push(record)
  }

  const refused = records.length - kept.length
  assert(kept.length <= telemetry_batch_records_max, 'a batch is bounded')
  assert(refused >= 0, 'no more are kept than were sent')
  const lost = Math.min(sent_dropped, count_max) + refused
  assert(lost <= count_max + telemetry_batch_records_max, 'the count dropped is bounded')
  return { records: kept, dropped: lost }
}

export function device_kind(agent: string, touch_points: number): TelemetryDevice {
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && touch_points > 1)) return 'ipad'
  if (/iPhone|iPod|Mobile/.test(agent)) return 'phone'
  if (/Macintosh|Mac OS X/.test(agent)) return 'mac'
  return 'other'
}
