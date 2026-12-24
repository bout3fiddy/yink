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
import { place_link_comment, place_link_source } from './shape_comments'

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
  assert(typeof text === 'string', 'shown words are text')
  return inline_bare(text)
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

// Read where an answer closes: its last few paragraphs, never code, a quote or a table.
function answer_spoken(text: string): YesAnswer | null {
  const parts = code_marked(text.split('\n')).join('\n').split(/(?:\r?\n){2,}/u)
  assert(parts.length > 0, 'an answer has a last paragraph')
  const last = parts.at(-1)!
  const found = parts.slice(-spoken_parts_max).flatMap((part) => offers_read(part))
  const asks = [...new Set(found)].map((one): YesAsk => ({ text: one }))

  if (asks.length === 0 || asks.length > yes_asks_max) return null

  const own = offers_read(last)
  const said = said_read(last)
  const only =
    !last.includes('](') &&
    own.length > 0 &&
    said.length === own.length &&
    said.every((one, index) => one === own[index])
  const lead = only ? text.slice(0, text.length - last.length).trimEnd() : text
  assert(text.endsWith(last) || !only, 'the paragraph that asks is the last')
  assert(asks.every((ask) => yes_text_valid(ask.text)), 'a question read can be sent back')
  return { lead, asks, spoken: true }
}

type BareFlags = {
  readonly strong: boolean
  readonly emphasis: boolean
  readonly links: boolean
}

type BareShown = {
  readonly kind: 'text' | 'link' | 'place' | 'reference' | 'code'
  readonly text: string
}

type BareFound = BareShown & { readonly end: number }

type BareSpan = {
  readonly kind: 'strong' | 'emphasis' | 'strong_emphasis'
  readonly inner_start: number
  readonly inner_end: number
  readonly end: number
  readonly flags: BareFlags
}

const bare_all: BareFlags = { strong: true, emphasis: true, links: true }
const bare_word = /[\p{L}\p{N}_]/u
const bare_space = /\s/u
const bare_backticks = /`+/y
const bare_link_pattern =
  /\[([^[\]\n]{0,512})\]\(([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)/y
const bare_autolink = /<((?:https?:\/\/|mailto:)[^\s<>]{1,2048})>/iy
const bare_url = /https?:\/\/[^\s<>"'`]{1,2048}/iy
const bare_place_link = new RegExp(place_link_source, 'uy')
const bare_place_suffix = /(?::\d{1,9}(?:[:-]\d{1,9})?|#[\w-]{1,64})$/
const bare_protocols: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:'])
const inline_span_length_max = 1024

const bare_extensions: ReadonlySet<string> = new Set(
  (
    'ts tsx mts cts js jsx mjs cjs json jsonc json5 md mdx css scss sass less html htm ' +
    'py pyi rb go rs swift kt kts java scala c h cc cpp cxx hpp m mm cs fs sh bash zsh fish ' +
    'ps1 yml yaml toml ini cfg conf env lock log txt csv tsv sql db sqlite xml plist svg png ' +
    'jpg jpeg gif webp ico pdf wasm zig lua php pl ex exs erl hs ml vue svelte astro dart ' +
    'gradle tf proto graphql gql patch diff tar tgz gz zip dmg ipa apk xcconfig pbxproj ' +
    'entitlements storyboard xib'
  ).split(' '),
)
const bare_path_segment = /^[\w.@+~*-]+$/
const bare_has_letter = /[A-Za-z]/
const bare_absolute_path = /^(?:~|\.{1,2})?\/[\w.@+*-]/
const bare_file_name = /^[\w@+-][\w.@+-]*\.([A-Za-z0-9]{1,16})$/
const bare_dot_file = /^\.[a-z][\w.-]{1,40}$/
const bare_constant_name = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/
const bare_variable_name = /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/
const bare_snake_name = /^_{0,2}[a-z][a-z0-9]*(?:_[a-z0-9]+)+_{0,2}$/
const bare_camel_name = /^[a-z][a-z0-9]+(?:[A-Z][a-z0-9]+)+$/
const bare_flag_name = /^--[a-z][a-z0-9-]+$/
const bare_member_name = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/
const bare_call_name =
  /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\(([\w$.,:'"/-]*)\)$/
const bare_product_name = /^[A-Z][a-z]+\.js$/

const code_span_read = (text: string, index: number): BareFound | null => {
  bare_backticks.lastIndex = index
  const run = bare_backticks.exec(text)?.[0] ?? ''
  assert(run.length >= 1, 'a code span opens with a backtick')
  const limit = Math.min(text.length, index + run.length + inline_span_length_max)
  let at = text.indexOf(run, index + run.length)

  while (at !== -1 && at < limit) {
    const longer = text[at + run.length] === '`' || text[at - 1] === '`'

    if (!longer) {
      let inner = text.slice(index + run.length, at)

      if (inner.trim() === '') return null

      if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ')) {
        inner = inner.slice(1, -1)
      }

      return { end: at + run.length, kind: 'code', text: inner }
    }

    at = text.indexOf(run, at + run.length + 1)
  }

  return null
}

const bare_reference_test = (word: string): boolean => {
  if (word.length < 2 || word.length > 256) return false
  if (word.includes('://') || /\s/.test(word)) return false
  if (word.includes('@') && !word.includes('/')) return false
  if (!bare_has_letter.test(word)) return false

  return (
    bare_path_test(word) ||
    bare_file_test(word) ||
    bare_constant_name.test(word) ||
    bare_variable_name.test(word) ||
    bare_snake_name.test(word) ||
    bare_camel_name.test(word) ||
    bare_flag_name.test(word) ||
    bare_member_test(word) ||
    bare_call_test(word)
  )
}

const bare_path_test = (word: string): boolean => {
  if (!word.includes('/') || !bare_has_letter.test(word)) return false

  if (bare_absolute_path.test(word)) {
    return word.split('/').every((segment) => segment === '' || bare_path_segment.test(segment))
  }

  const directory = word.endsWith('/')
  const segments = (directory ? word.slice(0, -1) : word).split('/')
  assert(segments.length >= 1, 'a split has a segment')
  assert(!bare_absolute_path.test(word), 'an absolute path was handled above')

  if (!segments.every((segment) => bare_path_segment.test(segment))) return false

  const last = segments.at(-1) ?? ''

  if (directory) return segments.every((segment) => bare_has_letter.test(segment))

  if (bare_extension_known(last) !== null) return true

  const marked = segments.some((segment) => /[._-]/.test(segment))
  return segments.length >= 3 && marked
}

const bare_file_test = (word: string): boolean => {
  if (bare_dot_file.test(word)) return !word.includes('..')

  const extension = bare_extension_known(word)

  if (extension === null || bare_product_name.test(word)) return false

  const base = word.slice(0, word.length - extension.length - 1)
  assert(base.length >= 1, 'a file name has a base')

  if (extension.length <= 2 && base.length < 2) return false

  return !/^\d+$/.test(base)
}

const bare_extension_known = (word: string): string | null => {
  const extension = bare_file_name.exec(word)?.[1]?.toLowerCase()

  if (extension === undefined || !bare_extensions.has(extension)) return null

  assert(word.toLowerCase().endsWith(`.${extension}`), 'the extension ends the name')
  return extension
}

const bare_code_part = (part: string): boolean =>
  bare_camel_name.test(part) ||
  bare_snake_name.test(part) ||
  bare_constant_name.test(part) ||
  /^[a-z]+[A-Z]/.test(part)

const bare_member_test = (word: string): boolean => {
  if (!bare_member_name.test(word)) return false
  return word.split('.').some((part) => bare_code_part(part))
}

const bare_call_test = (word: string): boolean => {
  const match = bare_call_name.exec(word)

  if (match === null) return false

  const name = match[1] ?? ''
  const args = match[2] ?? ''

  if (args === '') return true

  return name.includes('.') || name.split('.').some((part) => bare_code_part(part))
}

const bare_link_href = (raw: string): string | null => {
  if (raw.length === 0 || raw.length > 2048) return null
  if (/[\u0000- \u007f-\u009f\\]/.test(raw)) return null

  let url: URL

  try {
    url = new URL(raw)
  } catch {
    return null
  }

  if (!bare_protocols.has(url.protocol)) return null
  if (url.username !== '' || url.password !== '') return null
  if (url.protocol !== 'mailto:' && url.hostname === '') return null
  assert(url.href.length > 0, 'a parsed address has a form')
  return url.href
}

const bare_place_test = (address: string): boolean => {
  if (/^file:\/\/\/\S/i.test(address)) return true
  return bare_reference_test(address.replace(bare_place_suffix, ''))
}

const bare_place_words = (words: string, address: string): BareShown => {
  let shown = words.trim()

  if (shown.length >= 3 && shown.startsWith('`') && shown.endsWith('`')) {
    const inner = shown.slice(1, -1).trim()

    if (inner !== '' && !inner.includes('`')) {
      return { kind: bare_reference_test(inner) ? 'reference' : 'code', text: inner }
    }
  }

  if (shown === '') shown = address

  return {
    kind: bare_reference_test(shown) || shown === address ? 'reference' : 'text',
    text: shown,
  }
}

const bare_place_at = (text: string, index: number): BareFound | null => {
  bare_place_link.lastIndex = index
  const match = bare_place_link.exec(text)
  const place = match === null ? null : place_link_comment(match[1]!, match[2]!, match[3])

  if (match === null || place === null) return null

  return { end: index + match[0].length, kind: 'place', text: place.text }
}

const bare_parse = (text: string, flags: BareFlags): string => {
  let out = ''
  let start = 0
  let index = 0

  while (index < text.length) {
    const char = text[index]!

    if (char === '`') {
      index = code_span_read(text, index)?.end ?? index + 1
      continue
    }

    if (flags.links && char === '[') {
      index = bare_link_at(text, index, flags)?.end ?? index + 1
      continue
    }

    const span = char === '*' ? bare_emphasis_at(text, index, flags) : null

    if (span === null) {
      index += 1
      continue
    }

    out += bare_leaves(text.slice(start, index), flags)
    out += bare_parse(text.slice(span.inner_start, span.inner_end), span.flags)
    index = span.end
    start = index
  }

  return out + bare_leaves(text.slice(start), flags)
}

const bare_leaves = (text: string, flags: BareFlags): string => {
  let out = ''
  let start = 0
  let index = 0

  while (index < text.length) {
    const found = bare_leaf_at(text, index, flags)

    if (found === null) {
      index += 1
      continue
    }

    out += text.slice(start, index)
    out += found.text
    index = found.end
    start = index
  }

  return out + text.slice(start)
}

const bare_link_at = (text: string, index: number, flags: BareFlags): BareFound | null => {
  const place = bare_place_at(text, index)

  if (place !== null) return place

  bare_link_pattern.lastIndex = index
  const match = bare_link_pattern.exec(text)

  if (match === null) return null

  const end = index + match[0].length
  const address = match[2] ?? ''
  const href = bare_link_href(address)

  if (href === null && bare_place_test(address)) {
    return { end, ...bare_place_words(match[1] ?? '', address) }
  }

  if (href === null) return { end, kind: 'text', text: match[0] }

  const raw = (match[1] ?? '').trim()

  if (raw === '') return { end, kind: 'link', text: href }

  const plain = bare_parse(raw, {
    strong: flags.strong,
    emphasis: flags.emphasis,
    links: false,
  })
  return { end, kind: 'link', text: plain || href }
}

const bare_leaf_at = (text: string, index: number, flags: BareFlags): BareFound | null => {
  const char = text[index]!

  if (char === '`') return code_span_read(text, index)

  if (!flags.links) return null

  if (char === '[') return bare_link_at(text, index, flags)

  if (char === '!' && text[index + 1] === '[') {
    const found = bare_link_at(text, index + 1, flags)

    if (found === null) return null

    if (found.kind !== 'text') return found

    return { end: found.end, kind: 'text', text: `!${found.text}` }
  }

  if (char === '<') {
    bare_autolink.lastIndex = index
    const match = bare_autolink.exec(text)
    const href = match === null ? null : bare_link_href(match[1] ?? '')

    if (match === null || href === null) return null

    return { end: index + match[0].length, kind: 'link', text: match[1] ?? '' }
  }

  if ((char === 'h' || char === 'H') && !bare_word.test(text[index - 1] ?? ' ')) {
    return bare_url_at(text, index)
  }

  return null
}

const bare_emphasis_at = (
  text: string,
  index: number,
  flags: BareFlags,
): BareSpan | null => {
  const before = text[index - 1]

  if (before === '*' || (before !== undefined && bare_word.test(before))) return null

  if (text.startsWith('***', index)) {
    if (text[index + 3] === '*' || !flags.strong || !flags.emphasis) return null
    return bare_emphasis_scan(text, index, '***', 'strong_emphasis', flags)
  }

  if (text.startsWith('**', index)) {
    if (!flags.strong) return null
    return bare_emphasis_scan(text, index, '**', 'strong', flags)
  }

  if (!flags.emphasis) return null

  return bare_emphasis_scan(text, index, '*', 'emphasis', flags)
}

const bare_emphasis_scan = (
  text: string,
  index: number,
  mark: '*' | '**' | '***',
  kind: BareSpan['kind'],
  flags: BareFlags,
): BareSpan | null => {
  const inner_start = index + mark.length
  const first = text[inner_start]

  if (first === undefined || bare_space.test(first) || first === '*') return null

  const limit = Math.min(text.length, inner_start + inline_span_length_max)
  let at = inner_start

  while (at < limit) {
    if (text[at] === '`') {
      at = code_span_read(text, at)?.end ?? at + 1
      continue
    }

    if (flags.links && text[at] === '[') {
      const found = bare_link_at(text, at, flags)

      if (found !== null) {
        at = found.end
        continue
      }
    }

    if (at > inner_start && bare_emphasis_closes(text, at, mark)) {
      const inner: BareFlags = {
        strong: kind === 'emphasis' ? flags.strong : false,
        emphasis: kind === 'strong' ? flags.emphasis : false,
        links: flags.links,
      }

      return { kind, inner_start, inner_end: at, end: at + mark.length, flags: inner }
    }

    at += 1
  }

  return null
}

const bare_emphasis_closes = (
  text: string,
  at: number,
  mark: '*' | '**' | '***',
): boolean => {
  if (!text.startsWith(mark, at)) return false

  const after = text[at + mark.length]

  if (after === '*' || bare_word.test(after ?? ' ')) return false

  const prev = text[at - 1] ?? ' '

  if (!bare_space.test(prev) && prev !== '*') return true

  if (mark === '**' && prev === '*') {
    const before = text[at - 2] ?? ' '
    return before !== '*' && !bare_space.test(before)
  }

  if (mark === '*' && prev === '*' && text[at - 2] === '*') {
    const before = text[at - 3] ?? ' '
    return before !== '*' && !bare_space.test(before)
  }

  return false
}

const bare_count = (text: string, char: string): number => {
  let count = 0

  for (const each of text) if (each === char) count += 1

  return count
}

const bare_url_at = (text: string, index: number): BareFound | null => {
  bare_url.lastIndex = index
  const match = bare_url.exec(text)

  if (match === null) return null

  let raw = match[0]

  while (raw.length > 0 && /[.,;:!?'"”’)\]]$/.test(raw)) {
    const closing = raw.endsWith(')')

    if (closing && bare_count(raw, '(') >= bare_count(raw, ')')) break

    raw = raw.slice(0, -1)
  }

  const href = bare_link_href(raw)

  if (href === null) return null

  return { end: index + raw.length, kind: 'link', text: raw }
}

const inline_bare = (text: string): string => bare_parse(text, bare_all)

// A sentence's words without the marks that only dress them.
const words_bare = (text: string): string => {
  const codes: string[] = []
  let mark = '~'

  while (text.includes(mark)) mark += '~'

  let out = ''
  let start = 0
  let index = 0

  while (index < text.length) {
    if (text[index] !== '`') {
      index += 1
      continue
    }

    const code = code_span_read(text, index)

    if (code === null) {
      index += 1
      continue
    }

    out += text.slice(start, index)
    out += `${mark}${codes.length}~`
    codes.push(text.slice(index, code.end))
    index = code.end
    start = code.end
  }

  out += text.slice(start)
  let bare = inline_bare(out)

  for (const [at, code] of codes.entries()) {
    bare = bare.split(`${mark}${at}~`).join(code)
  }

  return bare.trim()
}

function said_read(part: string): string[] {
  assert(!part.includes('\n\n'), 'a paragraph is read at a time')

  if (/^\s*(?:```|>|\||Comments on shapes:)/u.test(part)) return []

  const lines = part
    .split('\n')
    .map((line) => words_bare(line).replace(/^(?:[-*+•]|\d{1,3}[.)])[ \t]+/u, ''))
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

  for (const line of text.split('\n')) {
    const index = asks.findIndex(
      (ask, at) => picks[at] === null && pick_read(asks, ask, at, line) !== null,
    )

    if (index < 0) rest.push(line)
    else picks[index] = pick_read(asks, asks[index]!, index, line)
  }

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
