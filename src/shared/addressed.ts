// A message that opens with @ and an agent's name is for that agent alone. The name is one
// of the board's own, whole, in any case: words that name no agent are words for everyone.

import { assert } from './assert'

export const agents_shown_max = 32

const wordlike = /[\p{L}\p{N}\p{M}_]/u

const prefix_cut = (text: string, lowered: string): number => {
  let cut = 0
  while (cut < text.length && text.slice(0, cut).toLowerCase().length < lowered.length) cut += 1
  return cut
}

// The agent a message names, as the board spells it.
export function addressed_to(text: string | undefined, names: readonly string[]): string | null {
  assert(Array.isArray(names), 'the agents of a board are listed')
  assert(names.every((name) => name.length > 0), 'an agent has a name')
  const said = (text ?? '').trimStart()

  if (!said.startsWith('@')) return null

  const rest = said.slice(1)
  let found: string | null = null
  let found_cut = 0
  let found_exact = false

  for (const name of names) {
    const lower = name.toLowerCase()
    const cut = prefix_cut(rest, lower)
    const spelled = rest.slice(0, cut)
    const whole = spelled.toLowerCase() === lower && !wordlike.test(rest.charAt(cut))
    const exact = spelled === name

    // Of two names where one begins the other, the longer is the one written out.
    if (
      whole &&
      (found === null ||
        cut > found_cut ||
        (cut === found_cut && exact && !found_exact))
    ) {
      found = name
      found_cut = cut
      found_exact = exact
    }
  }

  assert(found === null || names.includes(found), 'only an agent of this board is named')
  return found
}

// The names a message being typed could still become: what follows a lone @ so far.
export function address_matches(text: string, names: readonly string[]): readonly string[] {
  assert(Array.isArray(names), 'the agents of a board are listed')

  if (!text.startsWith('@') || text.includes('\n') || addressed_to(text, names) !== null) return []

  const typed = text.slice(1).toLowerCase()
  const matches = names.filter((name) => name.toLowerCase().startsWith(typed))
  assert(matches.length <= names.length, 'a match is one of the names')
  return matches
}

export function address_join(name: string, words: string, names: readonly string[]): string {
  assert(names.includes(name), 'only an agent of this board is named')
  const one = `@${name} ${words}`
  if (addressed_to(one, names) === name) return one
  const two = `@${name}  ${words}`
  assert(addressed_to(two, names) === name, 'an address names the agent it was made for')
  return two
}

// The message, addressed to this agent in place of whoever it named, or to no one.
export function address_set(text: string, names: readonly string[], name: string | null): string {
  assert(name === null || names.includes(name), 'only an agent of this board is named')
  const held = addressed_to(text, names)
  const typing = address_matches(text, names).length > 0 || text === '@'
  const rest = text.trimStart().slice(1)
  const cut = held === null ? 0 : prefix_cut(rest, held.toLowerCase())
  const said = held !== null ? rest.slice(cut) : typing ? '' : text
  const words = said.trimStart()
  assert(words.length <= text.length, 'addressing adds no words')
  return name === null ? words : address_join(name, words, names)
}
