// Only counts and fixed outcomes cross the direct line. Reconstruct the record at both ends:
// neither an edited browser store nor an unexpected error message can supply arbitrary text.
import { assert } from './assert'
import { why_words, type Why } from './direct_why'
import { telemetry_devices, type TelemetryDevice } from './telemetry'

export const history_max = 16
export const history_ms = 14 * 86_400_000
export const stages = ['offer', 'handshake', 'answer', 'checks', 'channel', 'open'] as const
export type Stage = typeof stages[number]

// When each step of a meeting was done, in ms from its start: the offer made, the computer's
// answer here, the answer taken in, the page's first place found, a way between the two
// (`path`), that way made safe, the first channel open, and the second. A slow meeting then says
// which step was slow.
export const steps = [
  'offer', 'answer', 'taken', 'place', 'path', 'secure', 'open', 'live',
] as const
export type Step = typeof steps[number]
export type Steps = { [step in Step]?: number }

// The way a line went, by kind alone: where the page and the computer were found (h host, s seen
// from outside, p seen by the other, r relayed). `hh` is both where they are. No address.
const way_shape = /^[hspr?]{2}$/
// Whether the page was opened, or came back into sight, before the meeting.
export const arrivals = ['load', 'sight'] as const
export type Arrival = typeof arrivals[number]

export type Attempt = {
  start: number
  ms: number
  dev: TelemetryDevice
  stage: Stage
  why: Why | 'unmet' | 'open' | 'interrupted'
  status: number
  meeting: string
  sent: number | null
  got: number | null
  heard: number | null
  steps?: Steps
  // How long before the start the page was opened or came into sight, and which.
  came?: Arrival
  came_ms?: number
  way?: string
  // There and back on that way, in ms.
  trip_ms?: number
}

const bounded = (n: unknown, max: number) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= max

// What tells only of speed is left out where it is not of its shape: the rest still counts.
function speed_read(raw: Attempt): Pick<Attempt, 'steps' | 'came' | 'came_ms' | 'way' | 'trip_ms'> {
  assert(raw !== null, 'a record was given')
  const said = raw.steps && typeof raw.steps === 'object' ? raw.steps : {}
  const done: Steps = {}
  for (const step of steps) if (bounded(said[step], history_ms)) done[step] = said[step]
  assert(Object.keys(done).length <= steps.length, 'only known steps are kept')
  const { came, came_ms, way, trip_ms } = raw
  return {
    ...(Object.keys(done).length > 0 ? { steps: done } : {}),
    ...(came && arrivals.includes(came) && bounded(came_ms, history_ms) ? { came, came_ms } : {}),
    ...(typeof way === 'string' && way_shape.test(way) ? { way } : {}),
    ...(bounded(trip_ms, 60_000) ? { trip_ms } : {}),
  }
}

export function attempt_read(raw: unknown, now: number): Attempt | null {
  assert(Number.isFinite(now), 'expiry uses a clock')
  if (!raw || typeof raw !== 'object') return null
  const { start, ms, dev, stage, why, status, meeting, sent, got, heard } = raw as Attempt
  if (!Number.isSafeInteger(start) || start <= now - history_ms || start > now + 60_000) return null
  if (!bounded(ms, history_ms) || !bounded(status, 599)) return null
  if (start + ms > now + 60_000 || (status > 0 && status < 100)) return null
  if (!telemetry_devices.includes(dev) || !stages.includes(stage)) return null
  if (typeof why !== 'string' || !(Object.hasOwn(why_words, why) ||
      why === 'unmet' || why === 'open' || why === 'interrupted')) return null
  if (typeof meeting !== 'string' || (meeting !== '' && !/^[0-9a-f]{8}$/.test(meeting))) return null
  if (![sent, got, heard].every((n) => n === null || bounded(n, 1_000_000))) return null
  const speed = speed_read(raw as Attempt)
  assert((speed.came === undefined) === (speed.came_ms === undefined), 'an arrival has its time')
  return { start, ms, dev, stage, why, status, meeting, sent, got, heard, ...speed }
}
