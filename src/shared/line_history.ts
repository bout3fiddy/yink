// Only counts and fixed outcomes cross the direct line. Reconstruct the record at both ends:
// neither an edited browser store nor an unexpected error message can supply arbitrary text.
import { assert } from './assert'
import { why_words, type Why } from './direct_why'
import { telemetry_devices, type TelemetryDevice } from './telemetry'

export const history_max = 16
export const history_ms = 14 * 86_400_000
export const stages = ['offer', 'handshake', 'answer', 'checks', 'channel', 'open'] as const
export type Stage = typeof stages[number]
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
}

const bounded = (n: unknown, max: number) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= max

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
  return { start, ms, dev, stage, why, status, meeting, sent, got, heard }
}
