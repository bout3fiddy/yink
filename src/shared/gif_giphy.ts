// A GIF taken from Giphy, as a message names it: by its id, with how it was found. The computer
// fetches it itself, so its pixels never cross from the device that chose it.

import { assert } from './assert'

export const gif_id_pattern = /^[A-Za-z0-9]{1,40}$/

// How a GIF was found: the words looked for, and what Giphy calls the one taken.
export type GifFrom = { readonly searched: string; readonly title: string }
export type GifGiphy = GifFrom & { readonly id: string }

const names = ['id', 'searched', 'title']

// A page from before 29 December 2026, or a message it kept, also says what Giphy says it shows.
const names_before = ['alt', ...names]
const word_max = 512

export function gif_giphy_valid(value: unknown): value is GifGiphy {
  assert(value !== undefined, 'a GIF named is given')
  if (value === null || typeof value !== 'object') return false

  const one = value as Record<string, unknown>
  const given = Object.keys(one).sort()
  assert(names.length === 3, 'a GIF is named by its id and how it was found')
  return [names, names_before].some((known) => known.join() === given.join()) &&
    given.every((name) => typeof one[name] === 'string' && one[name].length <= word_max) &&
    gif_id_pattern.test(one.id as string)
}
