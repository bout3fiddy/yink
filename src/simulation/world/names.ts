// What things are called, wherever the board tells of it. A name shows something to whoever reads
// it, and holds nothing that turns or hides the words around it: else one thing passes for another.

import { hides_words, is_broken, is_unseen, turns_words } from './classes'
import { by_program } from './words'
import type { World } from './world'

const inner = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const is_name = /(^|_)(name|label|title|question)$/
const depth_max = 8
// What stands on a board is whatever people and agents put there.
const of_others = /^\/api\/(drawing\.json|whiteboard\/(native\/scene|take\/read))/

// Written as they are, or as numbers.
const maybe_hidden = new RegExp('[\\p{Bidi_Control}\\ufff9-\\ufffb\\x7f-\\x9f' +
  '\\u{e0000}-\\u{e007f}]|\\\\u(d[89a-f]|0[016]|20[026]|fff)', 'iu')

// What was wrong with its own request holds what it wrote itself.
const its_own = /^(reason|message|error|detail)$/

// An agent does what it reads, and the person sees what it was told: both read the same words.
export function handed_look(world: World, address: string, bytes: string | Uint8Array): void {
  const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString()
  if (!maybe_hidden.test(text)) return
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return
  }
  const place_of = address.replace(/\?.*/, '')
  const walk = (place: string, at: unknown, depth: number): void => {
    if (typeof at === 'string') {
      const what = turns_words(at) ? 'turned' : hides_words(at) ? 'hidden'
        : is_broken(at) ? 'broken' : null
      if (what === null) return
      world.finding('a name shows what it is', `handed to an agent, ${what}: ${place}`,
        `An agent reads words that a person sees otherwise, or not at all, in ${place}.`,
        JSON.stringify(at).slice(0, 600))
    }
    if (!inner(at) || depth >= depth_max) return
    for (const [key, one] of Object.entries(at)) {
      if (depth === 0 && its_own.test(key)) continue
      const plain = Array.isArray(at) ? '#' : key.replace(/[0-9a-f-]{12,}|^\w+:.*/, '…')
      walk(`${place} ${plain}`, one, depth + 1)
    }
  }
  walk(place_of, json, 0)
}

export function names_look(world: World, address: string, value: unknown): void {
  const place_of = address.replace(/\?.*/, '')
  if (of_others.test(place_of)) return
  const walk = (place: string, name: string, at: unknown, depth: number): void => {
    if (typeof at === 'string') {
      if (is_name.test(name) && at !== '') name_check(world, place, at)
      const [wrong] = by_program.exec(at) ?? []
      if (wrong !== undefined) {
        world.finding('a name shows what it is', `told instead of words: ${wrong} in ${place}`,
          `${place} says “${wrong}”, which nobody wrote.`, JSON.stringify(at).slice(0, 600))
      }
      return
    }
    if (!inner(at) || depth >= depth_max) return
    for (const [key, one] of Object.entries(at)) {
      const plain = Array.isArray(at) ? '#' : key.replace(/^default$|[0-9a-f-]{12,}|^\w+:.*/, '…')
      walk(`${place} ${plain}`, Array.isArray(at) ? name : key, one, depth + 1)
    }
  }
  walk(place_of, '', value, 0)
}

function name_check(world: World, place: string, name: string): void {
  const detail = `${place}\n${JSON.stringify(name).slice(0, 400)} (${
    [...name].slice(0, 40).map((one) => one.codePointAt(0)!.toString(16)).join(' ')})`
  if (turns_words(name)) {
    world.finding('a name shows what it is', `a name turns the words around it: ${place}`,
      `A name in ${place} holds signs that turn the order in which letters are shown.`, detail)
  }
  if (hides_words(name)) {
    world.finding('a name shows what it is', `a name holds what is not shown: ${place}`,
      `A name in ${place} holds signs that programs read and people do not see.`, detail)
  }
  if (is_broken(name)) {
    world.finding('a name shows what it is', `a name holds half a sign: ${place}`,
      `A name in ${place} holds half a sign, which cannot be written to a file as it is.`, detail)
  }
  if (!is_unseen(name)) return
  world.finding('a name shows what it is', `a name nobody can see: ${place}`,
    `A name in ${place} shows nothing at all.`, detail)
}
