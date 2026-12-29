import { assert } from './assert'

export const gif_id_pattern = /^[A-Za-z0-9]{1,40}$/

export type GifFrom = { readonly searched: string; readonly title: string }
export type GifGiphy = GifFrom & { readonly id: string }

const names = ['id', 'searched', 'title']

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
