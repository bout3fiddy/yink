// A text that somebody is told is told whole, or there is a sign that it is cut. Long texts bear
// a mark at the start, in the middle and at the end: whoever is told one of these and not the
// others is told a part, and must be able to see that. It holds wherever anybody is told anything.

import type { Mark } from './marks'
import type { World } from './world'

const sign = new RegExp('…|\\.{3}|\\b(cut|truncated|shortened|omitted|left out|not shown|more|' +
  '\\d+ (of \\d+ )?(letters|characters|chars|bytes))\\b', 'i')
// Beside a text among data: `text_cut`, `more`, …
const sign_named = /cut|trunc|omit|left|partial|short|more|preview|excerpt/i
const folder_ends = /^[^()/]{0,30}\([0-9a-f]{16}\)/
const beside_max = 200
const depth_max = 12
const between = /^[^a-z0-9]{0,12}(?:n\b)?[^a-z0-9]{0,12}/i

const inner = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

// All of it was given to Yink, so all of it is there to be told.
export function long_given({ long }: Mark, text: string): void {
  if (long !== undefined && long.words.every((word) => text.includes(word))) long.given = true
}

// Where a part of the long text that begins here ends.
function part_end(told: string, from: number, long: string, at: number): number {
  let end = from
  for (const word of long.slice(at).split(' ')) {
    const next = end === from ? end : end + between.exec(told.slice(end, end + 30))![0].length
    if (!told.startsWith(word, next)) break
    end = next + word.length
  }
  return end
}

// The part of the text that is told without the rest and without a sign for it. Null when all is
// well.
function cut_silently(told: string, { long }: Mark): string | null {
  const { text, words } = long!
  const there = words.map((word) => told.indexOf(word))
  const first = there.findIndex((at) => at >= 0)
  const last = there.reduce((found, at, place) => at >= 0 ? place : found, -1)
  if (first < 0 || there.every((at) => at >= 0)) return null
  const begin = there[first]!
  const end = part_end(told, there[last]!, text, text.indexOf(words[last]!))
  // The mark alone may be the name of something else, such as of a file with the text in it.
  const alone = first === last && (first === 2
    ? !/and \d+\W{1,4}$/.test(told.slice(Math.max(0, begin - 20), begin))
    : end - begin <= words[first]!.length)
  if (alone) return null
  const near = told.slice(Math.max(0, begin - beside_max), begin) +
    told.slice(last === 2 ? begin : end, end + beside_max)
  // A folder is called after the start of a board's name, with the number of the board behind it.
  if (folder_ends.test(told.slice(end, end + 30))) return null
  return sign.test(near) ? null : told.slice(begin, Math.min(end, begin + 1000))
}

// Among data each text stands by itself, and the sign for it in it or in what stands beside it.
function cut_among(value: unknown, mark: Mark, place = '', depth = 0): string | null {
  if (!inner(value) || depth > depth_max) return null
  const signed = Object.entries(value).some(([name, one]) =>
    sign_named.test(name) && one !== false && one !== null && one !== 0 ||
    one === mark.long!.text.length)
  for (const [name, one] of Object.entries(value)) {
    const here = `${place} ${Array.isArray(value) ? '#' : name.replace(/[0-9a-f-]{12,}/, '…')}`
    if (typeof one !== 'string') {
      const found = cut_among(one, mark, here, depth + 1)
      if (found !== null) return found
    } else if (!signed) {
      const cut = cut_silently(one, mark)
      if (cut !== null) return `${here}: ${cut}`
    }
  }
  return null
}

// `told`: a text, or data of which each text is told by itself.
export function whole_check(world: World, whom: string, where: string, told: unknown): void {
  const text = typeof told === 'string' ? told : JSON.stringify(told) ?? ''
  for (const mark of world.marks.in(text)) {
    const { long } = mark
    if (long === undefined || !long.given) continue
    if (long.words.every((word) => text.includes(word))) continue
    const cut = typeof told === 'string' ? cut_silently(told, mark) : cut_among(told, mark)
    if (cut === null) continue
    const [, place = ''] = typeof told === 'string' ? [] : /^([^:]*):/.exec(cut) ?? []
    world.finding('told whole, or that it is cut',
      `cut and not said: ${mark.kind}, ${where}${place}`,
      `${whom} is told a part of a ${mark.kind} as if it were all of it: ${where}${place}.`,
      `${long.text.length} letters given, told: ${cut}`)
  }
}
