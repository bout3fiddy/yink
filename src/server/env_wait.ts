import { assert } from '../shared/assert'

export function env_ms(name: string, fallback: number, min: number): number {
  assert(/^TLDRAW_SYNC_[A-Z_]+_MS$/.test(name), 'a wait is set in milliseconds by its own name')
  assert(Number.isSafeInteger(fallback) && fallback >= min, 'the default is a wait allowed')
  const raw = process.env[name]
  if (raw === undefined || !/^\d{1,12}$/.test(raw)) return fallback

  const value = Number(raw)
  assert(Number.isSafeInteger(value) && value >= 0, 'the digits of a wait are a whole number')
  return value >= min ? value : fallback
}
