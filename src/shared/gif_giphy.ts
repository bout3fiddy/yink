// A GIF taken from Giphy, as a message names it: by its id, with how it was found. The computer
// fetches it itself, so its pixels never cross from the device that chose it.

import { assert } from './assert'

export const gif_id_pattern = /^[A-Za-z0-9]{1,40}$/

// How a GIF was found: the words looked for, and what Giphy says of the one taken.
export type GifFrom = { readonly searched: string; readonly title: string; readonly alt: string }
export type GifGiphy = GifFrom & { readonly id: string }

const names = ['alt', 'id', 'searched', 'title']
const word_max = 512

export function gif_giphy_valid(value: unknown): value is GifGiphy {
  assert(value !== undefined, 'a GIF named is given')
  if (value === null || typeof value !== 'object') return false

  const one = value as Record<string, unknown>
  assert(names.length === 4, 'a GIF is named by its id and three words')
  return Object.keys(one).sort().join() === names.join() &&
    names.every((name) => typeof one[name] === 'string' && one[name].length <= word_max) &&
    gif_id_pattern.test(one.id as string)
}
