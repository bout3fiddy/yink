import { png_header } from '../shared/chat_crop'
import { unplain_pattern } from '../shared/multiplayer'

export const live_source_bytes_max = 128 * 1024
export const live_source_too_large =
  'Use a file of ' + live_source_bytes_max / 1024 + ' KiB or less.'
export const live_data_bytes_max = 8 * 1024

export const still_edge_max = 1024
export const still_chars_max = 256 * 1024
export const live_error_code_points_max = 300
export const live_compile_error_code_points_max = 256
export const live_source_shown_code_points_max = 2048

export function live_clip(text: string, max_code_points: number): string {
  const kept: string[] = []
  for (const character of text) {
    if (kept.length === max_code_points) {
      kept.pop()
      return kept.join('') + '…'
    }
    kept.push(character)
  }
  return text
}

export type LiveMessage =
  | { kind: 'ready' }
  | { kind: 'still'; png: string }
  | { kind: 'error'; message: string }
  | { kind: 'event'; name: string; value: boolean | number | string | null }

const error_code_points_scanned_max = live_error_code_points_max * 2

function error_text(message: string): string {
  const kept: string[] = []
  let scanned = 0
  for (const character of message) {
    scanned += 1
    if (scanned > error_code_points_scanned_max) {
      if (kept.length === 0) return ''
      kept.pop()
      return kept.join('') + '…'
    }
    if (unplain_pattern.test(character)) continue
    if (kept.length === live_error_code_points_max) {
      kept.pop()
      return kept.join('') + '…'
    }
    kept.push(character)
  }
  return kept.join('')
}

function still_read(png: unknown): LiveMessage | null {
  if (typeof png !== 'string' || png.length > still_chars_max || png.length < 60) return null
  const size = png_header(png)
  if (!size || size.width_px > still_edge_max || size.height_px > still_edge_max) return null
  return /[^A-Za-z0-9+/=]/.test(png) ? null : { kind: 'still', png }
}

export function live_message(input: unknown, key: string): LiveMessage | null {
  if (!input || typeof input !== 'object') return null
  const msg = input as Record<string, unknown>
  if (msg.key !== key) return null
  const { kind, message, name, value } = msg
  if (kind === 'still') return still_read(msg.png)
  if (kind === 'ready') return { kind }
  if (kind === 'error' && typeof message === 'string') {
    return { kind, message: error_text(message) || 'The component failed.' }
  }
  if (kind !== 'event' || typeof name !== 'string' || name.length < 1 || name.length > 64 ||
      unplain_pattern.test(name)) {
    return null
  }
  if (value === null || typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' && value.length <= 512 && !unplain_pattern.test(value))) {
    return { kind, name, value }
  }
  return null
}

export function live_event_budget() {
  const events_per_second_max = 60
  let start = performance.now()
  let count = 0
  return () => {
    const now = performance.now()
    if (now - start >= 1000) {
      start = now
      count = 0
    }
    return ++count <= events_per_second_max
  }
}
