import { assert } from './assert'
import { text_shows_words } from './board_session'

export const page_name_length_max = 60

export const pages_max = 40

const page_name_scan_max = 1024

export const page_name_unplain_pattern =
  /[\x00-\x1f\x7f-\x9f\u2028\u2029\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]/u
const page_name_control_pattern = /[\x00-\x1f\x7f-\x9f]/u

export function page_name_clean(text: string): string | null {
  const name = page_name_read(text, false, false)
  assert(name === null || !page_name_unplain_pattern.test(name), 'a clean name is plain text')
  return name
}

export function page_name_saved(text: string): string | null {
  const name = page_name_read(text, true, false)
  assert(name === null || name.length <= text.length, 'repairing a name only removes signs')
  assert(name === null || page_name_clean(name) === name, 'a repaired name is clean')
  return name
}

export function page_name_stored_valid(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const valid = page_name_read(value, false, true) === value
  assert(!valid || value === value.trim(), 'a stored name has no outer spaces')
  assert(!valid || Array.from(value).length <= page_name_length_max, 'a stored name is bounded')
  return valid
}

function page_name_read(text: string, repair: boolean, legacy: boolean): string | null {
  let clean = ''
  let count = 0
  let scanned = 0
  let space = false

  for (const ch of text) {
    scanned += ch.length
    if (scanned > page_name_scan_max) break

    if (/\s/.test(ch)) {
      if (count > 0) {
        if (count + 2 > page_name_length_max) break
        space = true
      }
      continue
    }

    const refused = page_name_unplain_pattern.test(ch) &&
      (!legacy || !page_name_control_pattern.test(ch))
    if (refused) {
      if (repair && !page_name_control_pattern.test(ch)) continue
      return null
    }

    if (count + (space ? 2 : 1) > page_name_length_max) break

    if (space) {
      clean += ' '
      count += 1
      space = false
    }

    clean += ch
    count += 1
    if (count === page_name_length_max) break
  }

  if (count === 0 || !text_shows_words(clean)) return null

  assert(count <= page_name_length_max, 'a kept name is bounded')
  assert(clean === clean.trim(), 'a kept name has no outer spaces')
  assert(legacy || !page_name_unplain_pattern.test(clean), 'a kept name is plain text')
  return clean
}

export const page_name_numbered = (name: string) => /^Page \d{1,3}$/.test(name)
