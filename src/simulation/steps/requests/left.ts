// What requests leave behind, in words that are the same each time the same is asked: all that Yink
// tells and keeps in which their words and names stand, without dates, counts and names of others.

import { of_the_program, place_key } from '../../world/moves'
import type { View } from '../../world/views'
import type { World } from '../../world/world'
import { kept_texts } from './kept_counts'

type Said = { readonly place: string; readonly text: string; readonly told: string }

const depth_max = 12

// Every object by itself, with what it says in plain fields.
function objects(view: View): Said[] {
  const found: Said[] = []
  const walk = (at: string, value: unknown, depth: number): void => {
    if (typeof value !== 'object' || value === null || depth > depth_max) return
    const plain: string[] = []
    for (const [name, one] of Object.entries(value)) {
      if (typeof one === 'object' && one !== null) walk(`${at} ${name}`, one, depth + 1)
      // Numbers count what others do as well, and say when.
      else if (typeof one !== 'number' && !moves(`${at} ${name}`)) {
        plain.push((Array.isArray(value) ? String(one) : `${name}: ${one}`).replace(/\n/g, ' '))
      }
    }
    if (plain.length === 0) return
    const place = place_key(at)
    if (Array.isArray(value)) for (const one of plain) found.push({ place, text: one, told: one })
    else found.push({ place, text: plain.join('\n'), told: plain.sort().join('\n') })
  }
  for (const [address, value] of view) walk(address, value, 0)
  return found
}
const moves = (at: string): boolean =>
  of_the_program.some((pattern) => pattern.test(place_key(at)))

// Of each field which of the words stand in it, or the one word by which Yink says how it is. What
// somebody else wrote there is only something.
const one_of_yinks = /^(true|false|null|[a-z]{2,}(_[a-z]+)*)$/
function plainly(told: string, words: ReadonlyMap<string, string>): string {
  return told.split('\n').map((line) => {
    const [, name = '', value = line] = /^(\w+): (.*)$/s.exec(line) ?? []
    const ours = [...words].filter(([word]) => value.includes(word)).map(([, called]) => called)
    if (ours.length > 0) return `${name} <${ours.join(' ')}>`
    return `${name} ${one_of_yinks.test(value) ? value : value === '' ? 'nothing' : '…'}`
  }).join(', ')
}

export type Seen = { readonly told: readonly Said[]; readonly kept: readonly [string, string][] }
export const seen_now = (world: World, view: View): Seen =>
  ({ told: objects(view), kept: kept_texts(world) })

// What of it is about these words. On the disk only how often: it is written there in many ways.
export function left_of({ told, kept }: Seen, words: ReadonlyMap<string, string>): string[] {
  const all = [...words.keys()]
  const found = told.filter(({ text }) => all.some((word) => text.includes(word)))
    .map(({ place, told: one }) => `${place}: ${plainly(one, words)}`)
  const counts = new Map<string, number>()
  for (const [place, text] of kept) for (const [word, called] of words) {
    if (!text.includes(word)) continue
    const key = `kept in ${place}: ${called}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...found, ...[...counts].map(([key, count]) => `${key} ${count} times`)].sort()
}
