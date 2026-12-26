// Where and when a run takes place. Often near a moment at which a clock or a calendar does
// something that is easily forgotten: an hour left out or had twice, the end of a month or a year,
// a day that not every year has.

import { license_end_ms, license_ours } from '../../server/canvas_license'
import { assert } from '../../shared/assert'
import { pick, prng_named } from '../outside/chance'

const hour_ms = 3600 * 1000
const day_ms = 24 * hour_ms
const zones = [
  'UTC', 'America/New_York', 'Europe/London', 'Europe/Berlin', 'Asia/Kolkata', 'Asia/Tokyo',
  'America/St_Johns', 'Australia/Lord_Howe', 'America/Santiago', 'Pacific/Kiritimati',
]
const special_days = [
  '2024-02-28', '2024-02-29', '2024-03-01', '2026-12-31', '2027-01-31', '2027-03-14',
  '2027-03-28', '2027-04-04', '2027-10-03', '2027-10-31', '2027-11-07',
]
// The drawing library shows no drawing over https once its key has ended, and every release since
// then has another key. A run may go on for weeks.
const first_ms = Date.UTC(2026, 11, 26)
const last_ms = license_end_ms(license_ours)! - 60 * day_ms

export function when(seed: number): { zone: string; date_ms: number } {
  const prng = prng_named(seed, 'when')
  const zone = pick(prng, zones)
  assert(last_ms > first_ms, 'the key of the drawing library is good for a while')
  const plain_ms = first_ms + prng.below(last_ms - first_ms)
  if (prng.chance(0.6)) return { zone, date_ms: plain_ms }
  const day = Date.parse(pick(prng, special_days))
  return { zone, date_ms: day + prng.between(-14 * hour_ms, 24 * hour_ms) }
}
