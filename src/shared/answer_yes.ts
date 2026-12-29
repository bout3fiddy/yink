// Questions an agent ends its answer with, for the person to answer with a thumb. They are
// carried in the words it already sends, last in the answer, so no request, journal or host
// changes meaning, and an app that knows nothing of them still shows words that read well.
//
//   Charts are drawn. Two things before I finish.
//
//   Asks:
//   1. Push to main once tests pass?
//   2. Wide tables on the phone? [Swipe sideways | Smaller text]
//
// A question with no choices is answered yes or no. One with choices is answered with one of
// them, and the agent puts the one it would take first.
//
// Agents forget the block, and ask in a sentence: "Shall I build it?" So a go-ahead asked for in
// an answer's last words is read as such a question too (`spoken`). Only what a plain yes or no
// answers is: which of two, or what and how, stays words.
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

  // A few words to choose from, the agent's own pick first; none for a plain yes or no.
  readonly choices?: readonly string[]
}

// What the person picked for each question, by its place: a choice, 0 for a plain yes and 1 for
// a plain no, or null for a question they have not answered.
export type YesPicks = readonly (number | null)[]

export const yes_asks_max = 8
export const yes_text_max = 240
export const yes_choices_max = 6
export const yes_choice_max = 80
const plain_words = ['Yes', 'No'] as const

const header_pattern = /^\**asks\**:?\**$/iu
const line_pattern = /^(\d)[.)] +(\S.*)$/u
const choices_pattern = /^(.*\S)\s*\[([^[\]]*)\]$/u
const choices_end_pattern = /\[.*\]$/u
const unplain = /[\x00-\x1f\x7f-\x9f\u2028\u2029\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]/u
const fence_open_pattern = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/
const fence_close_pattern = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const code_mark = '\u0000'

const plain = (text: string, max: number) =>
  text !== '' && text === text.trim() && Array.from(text).length <= max && !unplain.test(text)

export const yes_text_valid = (value: unknown): value is string =>
  typeof value === 'string' && plain(value, yes_text_max)

function ask_read(words: string): YesAsk | null {
  assert(words !== '', 'a question has words')
  const match = choices_pattern.exec(words)

  if (match === null) {
    if (choices_end_pattern.test(words)) return null
    return yes_text_valid(words) ? { text: words } : null
  }

  const text = match[1]!
  const choices = match[2]!.split('|').map((one) => one.trim())
  const few = choices.length >= 2 && choices.length <= yes_choices_max
  const whole = few && new Set(choices).size === choices.length
  assert(text !== '', 'a question stands before its choices')
  return whole && yes_text_valid(text) && choices.every((one) => plain(one, yes_choice_max))
    ? { text, choices }
    : null
}

export type YesAnswer = {
  readonly lead: string
  readonly asks: readonly YesAsk[]

  // Asked in its sentences, not in a block. The words before them are then the answer less a
  // last paragraph that only asks: what is asked in passing stays where it was said.
  readonly spoken?: true
}

// The questions an answer ends with and the words before them, or null for one with none.
export function answer_yes(text: string): YesAnswer | null {
  assert(typeof text === 'string', 'an answer is text')
  const lines = text.trimEnd().split('\n')
  const prose = code_marked(lines)
  assert(prose.length === lines.length, 'code marking keeps lines aligned')
  const at = prose.map((line) => header_pattern.test(line.trim())).lastIndexOf(true)
  const asks = at < 0 ? null : asks_read(prose.slice(at + 1))

  if (asks === null) return answer_spoken(text.trimEnd())

  assert(asks.length > 0, 'a block asks something')
  return { lead: lines.slice(0, at).join('\n').trimEnd(), asks }
}

// Numbered from 1, a line each, with nothing after them. Anything else stays words.
function asks_read(block: readonly string[]): readonly YesAsk[] | null {
  const lines = block.map((line) => line.trim()).filter((line) => line !== '')
  const asks: YesAsk[] = []

  if (lines.length === 0 || lines.length > yes_asks_max) return null

  for (const [index, line] of lines.entries()) {
    const match = line_pattern.exec(line)
    const ask = match?.[1] === String(index + 1) ? ask_read(match[2]!) : null

    // The same question twice could not be told apart in the reply.
    if (ask === null || asks.some((one) => one.text === ask.text)) return null

    asks.push(ask)
  }

  assert(asks.length === lines.length, 'every line is a question')
  assert(new Set(asks.map((ask) => ask.text)).size === asks.length, 'no question is asked twice')
  return asks
}

function code_lines(lines: readonly string[]): boolean[] {
  const code = lines.map(() => false)
  let fence: string | null = null

  for (const [index, line] of lines.entries()) {
    const bare = line.endsWith('\r') ? line.slice(0, -1) : line

    if (fence === null) {
      const open = fence_open_pattern.exec(bare)
      if (open === null) continue
      fence = open[2]!
      assert(fence.length >= 3, 'a fence is three marks or more')
      code[index] = true
      continue
    }

    code[index] = true
    const close = fence_close_pattern.exec(bare)
    if (close !== null && close[1]![0] === fence[0] && close[1]!.length >= fence.length) {
      fence = null
    }
  }

  assert(code.length === lines.length, 'every line is code or prose')
  return code
}

function code_marked(lines: readonly string[]): string[] {
  const code = code_lines(lines)
  assert(code.length === lines.length, 'every line is code or prose')
  const marked = lines.map((line, index) => (code[index] ? code_mark : line))
  assert(
    marked.every((line, index) => code[index] === true || line === lines[index]),
    'prose is kept as written',
  )
  return marked
}

// A question as it reads: the marks an agent dresses its words with are not shown.
export const yes_shown = (text: string) => {
  const shown = marks_plain(text, false, false)
  assert(shown.length <= text.length, 'showing a question only takes marks away')
  return shown
}

// Whether an answer's words, its questions taken out, still ask them.
export const yes_repeats = (yes: YesAnswer, text: string) =>
  yes.spoken === true && yes.lead === text.trimEnd()

// A go-ahead asked for in a sentence: "Shall I …?", perhaps after "Once it is green, …".
const offer_pattern = new RegExp(
  '^(?:(?:if|when|once|after|so|and|then)\\b[^?]*, )?' +
    '(?:(?:shall|should|may|can) I|(?:do you|would you) (?:want|like) me to|want me to|' +
    '(?:is|are) (?:this|that|it|these|those) (?:ok|okay|all right|alright|fine)\\b)[^?]*\\?$',
  'iu',
)
const either_pattern = /\b(?:or|which|what|how|where|who)\b/iu
const spoken_parts_max = 3

// The lines the chat draws as blocks of their own: a quote's, from the ">" it opens with,
// and a table's rows, from its head over the rule under it. A bar with no rule under it is
// words, as the chat draws it.
const quote_line_pattern = /^ {0,3}>/u
const table_rule_pattern = /^ *\|(?: *:?-+:? *\|)+ *(?::?-+:? *)?$/
const bar_line = (line: string): boolean => line.trimStart().startsWith('|')

const drawn_of = (lines: readonly string[]): boolean[] => {
  const drawn = lines.map((line) => quote_line_pattern.test(line))
  let at = 0

  while (at < lines.length) {
    if (drawn[at] === true) {
      at += 1
      continue
    }

    const head = lines[at] ?? ''
    const rule = lines[at + 1] ?? ''
    const table =
      head.trimStart().startsWith('|') && rule.includes('|') && table_rule_pattern.test(rule)

    if (table) {
      while (at < lines.length && bar_line(lines[at] ?? '')) {
        drawn[at] = true
        at += 1
      }
      continue
    }

    at += 1
  }

  assert(at === lines.length, 'the lines are read to the last')
  assert(drawn.length === lines.length, 'every line is drawn or words')
  return drawn
}

// Where a paragraph's own words begin: the chat's blocks over them and none under them, for
// under them there is no place to cut, so null keeps them whole in the lead.
const own_at = (part: string): number | null => {
  const lines = part.split('\n')
  const drawn = drawn_of(lines)
  let start = 0

  while (start < drawn.length && drawn[start] === true) start += 1
  let at = start

  while (at < drawn.length && drawn[at] === false) at += 1
  assert(start <= at && at <= drawn.length, 'the blocks stand over the words read')
  if (at < drawn.length) return null

  const cut = start === 0 ? 0 : lines.slice(0, start).join('\n').length + 1
  assert(cut <= part.length + 1, 'the blocks end within their paragraph')
  return cut
}

// Read where an answer closes: its last few paragraphs of the agent's own words, as the chat
// draws them: never code, and a quote's or a table's lines are blocks of their own.
function answer_spoken(text: string): YesAnswer | null {
  const parts = code_marked(text.split('\n')).join('\n').split(/(?:\r?\n){2,}/u)
  assert(parts.length > 0, 'an answer has a last paragraph')
  const last = parts.at(-1)!
  const found = parts.slice(-spoken_parts_max).flatMap((part) => offers_read(part))
  const asks = [...new Set(found)].map((one): YesAsk => ({ text: one }))

  if (asks.length === 0 || asks.length > yes_asks_max) return null

  const own = offers_read(last)
  const said = said_read(last)
  const cut = own_at(last) ?? -1
  const only =
    cut >= 0 &&
    !last.includes('](') &&
    own.length > 0 &&
    said.length === own.length &&
    said.every((one, index) => one === own[index])
  const lead = only ? text.slice(0, text.length - last.length + cut).trimEnd() : text
  assert(!only || text.startsWith(lead), 'the lead is where the answer begins')
  assert(lead.length <= text.length, 'the lead is part of the answer')
  assert(text.endsWith(last) || !only, 'the paragraph that asks is the last')
  assert(asks.every((ask) => yes_text_valid(ask.text)), 'a question read can be sent back')
  return { lead, asks, spoken: true }
}

const backticks_pattern = /`+/y
const link_words_pattern = /\[([^\[\]\n]{0,512})\]\([^\[\]\r\n]*?\)/y
const span_length_max = 1024
const word_char = /[\p{L}\p{N}_]/u
const space_char = /\s/u

type Read = { readonly end: number; readonly words: string }

// A span's own words between equal runs of backticks, never read as marks again.
const code_span_at = (text: string, index: number): Read | null => {
  backticks_pattern.lastIndex = index
  const run = backticks_pattern.exec(text)?.[0] ?? ''
  assert(run.length >= 1, 'a code span opens with a backtick')
  const limit = Math.min(text.length, index + run.length + span_length_max)
  let at = text.indexOf(run, index + run.length)

  while (at !== -1 && at < limit) {
    const longer = text[at + run.length] === '`' || text[at - 1] === '`'

    if (longer) {
      at = text.indexOf(run, at + run.length + 1)
      continue
    }

    assert(at > index, 'a code span closes after it opens')
    let words = text.slice(index + run.length, at)

    if (words.startsWith(' ') && words.endsWith(' ') && words.length > 1) words = words.slice(1, -1)

    if (words.trim() === '') return null
    return { end: at + run.length, words }
  }

  return null
}

// The words a link shows: `[words](address)`, a place inside a file named in its address.
const link_words_at = (text: string, index: number): Read | null => {
  link_words_pattern.lastIndex = index
  const match = link_words_pattern.exec(text)
  return match === null ? null : { end: index + match[0].length, words: match[1] ?? '' }
}

// `***both***`, `**strong**` or `*words*`, paired as Markdown pairs them: a run of stars
// around nothing to close on stays words.
const emphasis_at = (text: string, index: number): Read | null => {
  const before = text[index - 1]
  if (before === '*' || (before !== undefined && word_char.test(before))) return null

  let mark = text[index] === '*' ? '*' : ''
  if (text.startsWith('***', index)) mark = text[index + 3] === '*' ? '' : '***'
  else if (text.startsWith('**', index)) mark = '**'
  if (mark === '') return null

  const inner_start = index + mark.length
  const first = text[inner_start]
  if (first === undefined || space_char.test(first) || first === '*') return null

  const limit = Math.min(text.length, inner_start + span_length_max)
  let at = inner_start

  while (at < limit) {
    if (text[at] === '`') { at = code_span_at(text, at)?.end ?? at + 1; continue }

    const link = text[at] === '[' ? link_words_at(text, at) : null

    if (link !== null) {
      at = link.end
      continue
    }

    if (at > inner_start && emphasis_closes(text, at, mark)) {
      return { end: at + mark.length, words: text.slice(inner_start, at) }
    }

    at += 1
  }

  return null
}

const emphasis_closes = (text: string, at: number, mark: string): boolean => {
  if (!text.startsWith(mark, at)) return false

  const after = text[at + mark.length]
  if (after === '*' || word_char.test(after ?? ' ')) return false

  const prev = text[at - 1] ?? ' '
  if (!space_char.test(prev) && prev !== '*') return true

  if (mark === '**' && prev === '*') {
    const before = text[at - 2] ?? ' '
    return before !== '*' && !space_char.test(before)
  }

  if (mark === '*' && prev === '*' && text[at - 2] === '*') {
    const before = text[at - 3] ?? ' '
    return before !== '*' && !space_char.test(before)
  }

  return false
}

// A line's words without the marks the chat only reads: emphasis loses its stars, a link its
// address, each code span its characters whole or as content, and lone marks stay as they are.
function marks_plain(text: string, whole: boolean, label: boolean): string {
  let out = ''
  let start = 0
  let at = 0

  while (at < text.length) {
    const char = text[at]
    const read =
      char === '`'
        ? code_span_at(text, at)
        : char === '['
          ? link_words_at(text, at)
          : char === '*'
            ? emphasis_at(text, at)
            : null

    if (read === null) at += 1
    else {
      assert(read.end > at, 'a mark read moves the reading on')
      assert(read.end <= text.length, 'a mark ends within its text')
      out += text.slice(start, at)

      if (char === '*') out += marks_plain(read.words, whole, label)
      else if (char === '[' && label) out += marks_plain(read.words, whole, false)
      else if (char === '[') out += text.slice(at, read.end)
      else out += whole ? text.slice(at, read.end) : read.words

      at = read.end
      start = at
    }
  }

  assert(out.length <= text.length, 'marks only take characters away')
  return out + text.slice(start)
}

// A sentence's words without the marks that only dress them.
const words_bare = (text: string) => {
  const bare = marks_plain(text.trim(), true, true).trim()
  assert(bare.length <= text.length, 'baring words only takes marks away')
  return bare
}

function said_read(part: string): string[] {
  assert(!part.includes('\n\n'), 'a paragraph is read at a time')

  if (/^\s*(?:```|Comments on shapes:)/u.test(part)) return []

  const raw = part.split('\n')
  const drawn = drawn_of(raw)
  const lines = raw
    .filter((_, index) => !drawn[index])
    .map((line) => words_bare(line).replace(/^(?:[-*+•]|\d{1,3}[.)])[ \t]+/u, ''))
  assert(lines.length <= raw.length, 'the chat draws the lines that are not read')
  const said = lines.flatMap((line) => line.split(/(?<=[.!?:;]) +/u))
  assert(said.length >= lines.length, 'every line says something, if nothing')
  return said
}

function offers_read(part: string): string[] {
  return said_read(part).filter(
    (one) => offer_pattern.test(one) && !either_pattern.test(one) && yes_text_valid(one),
  )
}

// What a question can be told, in words.
export const yes_words = (ask: YesAsk): readonly string[] => ask.choices ?? plain_words

export const yes_picks_none = (asks: readonly YesAsk[]): YesPicks => asks.map(() => null)

// Yes to everything: each question's yes, or the choice its agent put first.
export const yes_picks_all = (asks: readonly YesAsk[]): YesPicks => asks.map(() => 0)

export const yes_picks_some = (picks: YesPicks) => picks.some((pick) => pick !== null)

export function yes_picks_valid(asks: readonly YesAsk[], value: unknown): value is YesPicks {
  assert(asks.length > 0 && asks.length <= yes_asks_max, 'an answer asks a few things')
  return (
    Array.isArray(value) &&
    value.length === asks.length &&
    asks.every((ask, index) => {
      const pick: unknown = value[index]
      const whole = Number.isSafeInteger(pick) && Number(pick) >= 0
      return pick === null || (whole && Number(pick) < yes_words(ask).length)
    })
  )
}

const reply_escape = '\u200b'

function reply_line(asks: readonly YesAsk[], index: number, pick: number): string {
  const ask = asks[index]
  assert(ask !== undefined, 'a question that was asked is answered')
  assert(pick >= 0 && pick < yes_words(ask).length, 'a pick is one of its choices')
  const said = `${ask.text} ${yes_words(ask)[pick]!}`
  const line = asks.length === 1 ? said : `${index + 1}. ${said}`
  return line.startsWith('@') ? `${reply_escape}${line}` : line
}

// The lines that answer what was picked, or no words when nothing was.
export function yes_reply(asks: readonly YesAsk[], picks: YesPicks): string {
  assert(yes_picks_valid(asks, picks), 'the picks are of these questions')
  const lines = picks.flatMap((pick, index) =>
    pick === null ? [] : [reply_line(asks, index, pick)],
  )
  assert(lines.length <= asks.length, 'a question is answered once')
  assert(yes_picks_some(picks) === (lines.length > 0), 'words are said for what was picked')
  return lines.join('\n')
}

export type YesReplied = { readonly picks: YesPicks; readonly rest: string }

// What a message picked, and the words left once its picks are read, or null for one that
// picked nothing: an answer typed in other words stays words.
export function yes_replied(asks: readonly YesAsk[], text: string): YesReplied | null {
  assert(asks.length > 0, 'a reply is read against what was asked')
  assert(typeof text === 'string', 'a reply is text')
  const picks: (number | null)[] = asks.map(() => null)
  const rest: string[] = []
  const lines = text.split('\n')

  for (const line of lines) {
    const index = asks.findIndex(
      (ask, at) => picks[at] === null && pick_read(asks, ask, at, line) !== null,
    )

    if (index < 0) rest.push(line)
    else picks[index] = pick_read(asks, asks[index]!, index, line)
  }

  const picked = picks.filter((pick) => pick !== null).length
  assert(picked + rest.length === lines.length, 'a line is a pick or is kept')

  if (!yes_picks_some(picks)) return null

  assert(yes_picks_valid(asks, picks), 'what is read back could have been picked')
  return { picks, rest: rest.join('\n').trim() }
}

function pick_read(asks: readonly YesAsk[], ask: YesAsk, at: number, line: string) {
  assert(asks[at] === ask, 'a question is read in its place')

  for (let pick = 0; pick < yes_words(ask).length; pick += 1) {
    const replied = reply_line(asks, at, pick)
    if (replied === line || replied === `${reply_escape}${line}`) return pick
  }

  assert(yes_choices_max >= 1, 'a question has an answer to press')
  return null
}
