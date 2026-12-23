// Questions an agent ends its answer with, for the person to say yes to with a thumb. They are
// carried in the words it already sends, last in the answer, so no request, journal or host
// changes meaning, and an app that knows nothing of them still shows words that read well.
//
//   Charts are drawn. Two things before I finish.
//
//   Asks:
//   1. Push to main once tests pass?
//   2. Wide tables on the phone? [Swipe sideways | Smaller text]
//
// A question with no choices is answered yes. One with choices is answered with one of them,
// and the agent puts the one it would take first. There is no way to press no: what is not a
// yes is typed.
//
// The reply is an ordinary message: each question answered, as it was asked, with its answer
// after it, then whatever the person typed. The agent reads it with nothing to look up, and the
// chat reads it back into thumbs. A question left alone is not in it, so it is never a yes.
//
//   1. Push to main once tests pass? Yes
//
//   Keep the tables as they are for now.

import { assert } from './assert'

export type YesAsk = {
  readonly text: string

  // Two to four words to choose from, the agent's own pick first; none for a plain yes.
  readonly choices?: readonly string[]
}

// What the person picked for each question, by its place: a choice, 0 for a plain yes, or null
// for a question they have not answered.
export type YesPicks = readonly (number | null)[]

export const yes_header = 'Asks:'
export const yes_asks_max = 8
export const yes_text_max = 160
export const yes_choices_max = 4
export const yes_choice_max = 40
export const yes_word = 'Yes'

const line_pattern = /^(\d)\. (\S.*)$/u
const choices_pattern = /^(.*\S) \[([^[\]]+)\]$/u
const unplain = /[\x00-\x1f\x7f-\x9f\u2028\u2029\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]/u

const plain = (text: string, max: number) =>
  text !== '' && text === text.trim() && Array.from(text).length <= max && !unplain.test(text)

export const yes_text_valid = (value: unknown): value is string =>
  typeof value === 'string' && plain(value, yes_text_max)

function ask_read(words: string): YesAsk | null {
  assert(words !== '', 'a question has words')
  const match = choices_pattern.exec(words)

  if (match === null) return yes_text_valid(words) ? { text: words } : null

  const text = match[1]!
  const choices = match[2]!.split('|').map((one) => one.trim())
  const few = choices.length >= 2 && choices.length <= yes_choices_max
  const whole = few && new Set(choices).size === choices.length
  assert(text !== '', 'a question stands before its choices')
  return whole && yes_text_valid(text) && choices.every((one) => plain(one, yes_choice_max))
    ? { text, choices }
    : null
}

export type YesAnswer = { readonly lead: string; readonly asks: readonly YesAsk[] }

// The questions an answer ends with and the words before them, or null for an answer with none.
// Exact: numbered from 1, a line each, with nothing after them. Anything else stays words.
export function answer_yes(text: string): YesAnswer | null {
  assert(typeof text === 'string', 'an answer is text')
  const whole = text.trimEnd()
  const at = whole.lastIndexOf(`\n\n${yes_header}\n`)
  const block = at < 0 ? whole : whole.slice(at + 2)
  const [header, ...lines] = block.split('\n')

  if (header !== yes_header || lines.length === 0 || lines.length > yes_asks_max) return null

  const asks: YesAsk[] = []

  for (const [index, line] of lines.entries()) {
    const match = line_pattern.exec(line.trimEnd())
    const ask = match?.[1] === String(index + 1) ? ask_read(match[2]!) : null

    // The same question twice could not be told apart in the reply.
    if (ask === null || asks.some((one) => one.text === ask.text)) return null

    asks.push(ask)
  }

  assert(asks.length === lines.length, 'every line is a question')
  return { lead: at < 0 ? '' : whole.slice(0, at), asks }
}

const choices_count = (ask: YesAsk) => ask.choices?.length ?? 1

export const yes_picks_none = (asks: readonly YesAsk[]): YesPicks => asks.map(() => null)

// Yes to everything: each question's yes, or the choice its agent put first.
export const yes_picks_all = (asks: readonly YesAsk[]): YesPicks => asks.map(() => 0)

export const yes_picks_whole = (picks: YesPicks) => picks.every((pick) => pick !== null)

export function yes_picks_valid(asks: readonly YesAsk[], value: unknown): value is YesPicks {
  assert(asks.length > 0 && asks.length <= yes_asks_max, 'an answer asks a few things')
  return (
    Array.isArray(value) &&
    value.length === asks.length &&
    asks.every((ask, index) => {
      const pick: unknown = value[index]
      const whole = Number.isSafeInteger(pick) && Number(pick) >= 0
      return pick === null || (whole && Number(pick) < choices_count(ask))
    })
  )
}

function reply_line(asks: readonly YesAsk[], index: number, pick: number): string {
  const ask = asks[index]
  assert(ask !== undefined, 'a question that was asked is answered')
  assert(pick >= 0 && pick < choices_count(ask), 'a pick is one of its choices')
  const said = `${ask.text} ${ask.choices?.[pick] ?? yes_word}`
  return asks.length === 1 ? said : `${index + 1}. ${said}`
}

// The lines that answer what was picked, or no words when nothing was.
export function yes_reply(asks: readonly YesAsk[], picks: YesPicks): string {
  assert(yes_picks_valid(asks, picks), 'the picks are of these questions')
  const lines = picks.flatMap((pick, index) =>
    pick === null ? [] : [reply_line(asks, index, pick)],
  )
  assert(lines.length <= asks.length, 'a question is answered once')
  return lines.join('\n')
}

export type YesReplied = { readonly picks: YesPicks; readonly rest: string }

// What a message picked, and the words left once its picks are read, or null for one that
// picked nothing: a yes typed in other words stays words.
export function yes_replied(asks: readonly YesAsk[], text: string): YesReplied | null {
  assert(asks.length > 0, 'a reply is read against what was asked')
  assert(typeof text === 'string', 'a reply is text')
  const picks: (number | null)[] = asks.map(() => null)
  const rest: string[] = []

  for (const line of text.split('\n')) {
    const index = asks.findIndex(
      (ask, at) => picks[at] === null && pick_read(asks, ask, at, line) !== null,
    )

    if (index < 0) rest.push(line)
    else picks[index] = pick_read(asks, asks[index]!, index, line)
  }

  if (picks.every((pick) => pick === null)) return null

  assert(yes_picks_valid(asks, picks), 'what is read back could have been picked')
  return { picks, rest: rest.join('\n').trim() }
}

function pick_read(asks: readonly YesAsk[], ask: YesAsk, at: number, line: string) {
  assert(asks[at] === ask, 'a question is read in its place')

  for (let pick = 0; pick < choices_count(ask); pick += 1) {
    if (reply_line(asks, at, pick) === line) return pick
  }

  assert(yes_choices_max >= 1, 'a question has an answer to press')
  return null
}
