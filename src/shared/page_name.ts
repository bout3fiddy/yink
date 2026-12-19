// A page's name, given by the person or an agent and seen on every screen: a few words on one
// line, such as "Login flow". A page nobody has named is called by its number.

import { assert } from './assert'

export const page_name_length_max = 60

// tldraw's own limit: a board holds no more pages than its editor will make.
export const pages_max = 40

// The name as kept: one line, its spaces run together, at most `page_name_length_max`
// characters. Null when nothing is left.
export function page_name_clean(text: string): string | null {
  let clean = ''
  let count = 0
  let space = false

  for (const ch of text) {
    if (/\s/.test(ch)) {
      if (count > 0) space = true
      continue
    }

    if (count + (space ? 2 : 1) > page_name_length_max) break

    if (space) {
      clean += ' '
      count += 1
      space = false
    }

    clean += ch
    count += 1
  }

  if (count === 0) return null

  assert(count <= page_name_length_max, 'a kept name is bounded')
  assert(clean === clean.trim(), 'a kept name has no outer spaces')
  return clean
}

// The name tldraw gives the first page, and the board each new page, until it is named.
export const page_name_numbered = (name: string) => /^Page \d{1,3}$/.test(name)
