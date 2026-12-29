import type { Mark } from './marks'
import type { World } from './world'

const sign = new RegExp('…|\\.{3}|\\b(cut|truncated|shortened|omitted|left out|not shown|more|' +
  '\\d+ (of \\d+ )?(letters|characters|chars|bytes))\\b', 'i')
const sign_named = /cut|trunc|omit|left|partial|short|more|preview|excerpt/i
const folder_ends = /^[^()/]{0,30}\([0-9a-f]{16}\)/
const beside_max = 200
const depth_max = 12
const between = /^[^a-z0-9]{0,12}(?:n\b)?[^a-z0-9]{0,12}/i

const inner = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export function long_given({ long }: Mark, text: string): void {
  if (long !== undefined && long.words.every((word) => text.includes(word))) long.given = true
}

function part_end(told: string, from: number, long: string, at: number): number {
  let end = from
  for (const word of long.slice(at).split(' ')) {
    const next = end === from ? end : end + between.exec(told.slice(end, end + 30))![0].length
    if (!told.startsWith(word, next)) break
    end = next + word.length
  }
  return end
}

function cut_silently(told: string, { long }: Mark): string | null {
  const { text, words } = long!
  const there = words.map((word) => told.indexOf(word))
  const first = there.findIndex((at) => at >= 0)
  const last = there.reduce((found, at, place) => at >= 0 ? place : found, -1)
  if (first < 0 || there.every((at) => at >= 0)) return null
  const begin = there[first]!
  const end = part_end(told, there[last]!, text, text.indexOf(words[last]!))
  const alone = first === last && (first === 2
    ? !/and \d+\W{1,4}$/.test(told.slice(Math.max(0, begin - 20), begin))
    : end - begin <= words[first]!.length)
  if (alone) return null
  const near = told.slice(Math.max(0, begin - beside_max), begin) +
    told.slice(last === 2 ? begin : end, end + beside_max)
  if (folder_ends.test(told.slice(end, end + 30))) return null
  return sign.test(near) ? null : told.slice(begin, Math.min(end, begin + 1000))
}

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
