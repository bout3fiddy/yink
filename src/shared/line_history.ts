import { assert } from './assert'
import { why_words, type Why } from './direct_why'
import { telemetry_devices, type TelemetryDevice } from './telemetry'

export const history_max = 16
export const history_ms = 14 * 86_400_000
export const stages = ['offer', 'handshake', 'answer', 'checks', 'channel', 'open'] as const
export type Stage = typeof stages[number]

export const steps = [
  'offer', 'answer', 'taken', 'place', 'path', 'secure', 'open', 'live',
] as const
export type Step = typeof steps[number]
export type Steps = { [step in Step]?: number }

const way_shape = /^[hspr?]{2}$/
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
  came?: Arrival
  came_ms?: number
  way?: string
  trip_ms?: number
}

const bounded = (n: unknown, max: number) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= max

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
