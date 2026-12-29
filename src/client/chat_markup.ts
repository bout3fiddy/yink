import { assert } from '../shared/assert'
import { place_link_comment, place_link_source, type ShapeComment } from '../shared/shape_comments'
import { reference_test } from './chat_reference'
import { table_cells, table_end, table_starts, type Align } from './chat_table_cells'

export const markup_length_max = 16_384

const inline_span_length_max = 1024
const list_depth_max = 3
const link_href_length_max = 2048
const reference_length_max = 256
const reference_pieces_max = 48
const language_length_max = 32

const lead_length_max = 320

export type Leaf =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'reference'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | {
      readonly kind: 'link'
      readonly text: string
      readonly href: string
      readonly children?: readonly Inline[]
    }
  | { readonly kind: 'place'; readonly text: string; readonly place: ShapeComment }

export type Inline =
  | Leaf
  | { readonly kind: 'strong'; readonly children: readonly Inline[] }
  | { readonly kind: 'emphasis'; readonly children: readonly Inline[] }

export type ListItem = {
  readonly marker: string
  readonly depth: number
  readonly content: readonly Inline[]
}

export type Block =
  | { readonly kind: 'paragraph'; readonly lead: boolean; readonly content: readonly Inline[] }
  | { readonly kind: 'heading'; readonly content: readonly Inline[] }
  | { readonly kind: 'quote'; readonly content: readonly Inline[] }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: readonly ListItem[] }
  | { readonly kind: 'code'; readonly language: string | null; readonly text: string }
  | { readonly kind: 'rule' }
  | {
      readonly kind: 'table'
      readonly head: readonly Cell[]
      readonly rows: readonly (readonly Cell[])[]
      readonly align: readonly Align[]
    }

export type Cell = { readonly content: readonly Inline[]; readonly length: number }

assert(inline_span_length_max < markup_length_max, 'a span is shorter than a message')
assert(reference_length_max < inline_span_length_max, 'a reference fits in a span')

const fence_open_pattern = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/
const fence_close_pattern = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const heading_pattern = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/
const rule_pattern = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const quote_pattern = /^ {0,3}> ?(.*)$/
const list_pattern = /^( *)([-*+•]|\d{1,3}[.)])[ \t]+(\S.*)$/
const language_pattern = /^[a-z0-9][a-z0-9+#.-]*$/

export function markup_blocks(text: string): Block[] {
  if (text.length > markup_length_max) {
    return [{ kind: 'paragraph', lead: false, content: [{ kind: 'text', text }] }]
  }

  const lines = text.replaceAll('\r\n', '\n').split('\n')
  const blocks: Block[] = []
  let index = 0

  while (index < lines.length) {
    const before = index
    index = block_next(lines, index, blocks)
    assert(index > before, 'each block consumes at least one line')
    assert(index <= lines.length, 'a block ends within the message')
  }

  assert(blocks.length <= lines.length, 'at most one block per line')
  const first = blocks[0]

  if (
    blocks.length >= 2 &&
    first?.kind === 'paragraph' &&
    inline_length(first.content) <= lead_length_max
  ) {
    blocks[0] = { ...first, lead: true }
  }

  return blocks
}

function block_next(lines: readonly string[], start: number, out: Block[]): number {
  const line = lines[start]
  assert(line !== undefined, 'a block starts on a line')

  if (line.trim() === '') return start + 1

  const fence = fence_open_pattern.exec(line)

  if (fence !== null) return code_fenced(lines, start, fence, out)

  const heading = heading_pattern.exec(line)

  if (heading !== null && heading[1] !== '') {
    out.push({ kind: 'heading', content: inline_parse(heading[1] ?? '') })
    return start + 1
  }

  if (rule_pattern.test(line)) {
    out.push({ kind: 'rule' })
    return start + 1
  }

  if (quote_pattern.test(line)) return quote_collect(lines, start, out)

  if (list_pattern.test(line)) return list_collect(lines, start, out)

  if (table_starts(lines, start)) return table_collect(lines, start, out)

  return paragraph_collect(lines, start, out)
}

function block_opens(line: string): boolean {
  return (
    fence_open_pattern.test(line) ||
    (heading_pattern.exec(line)?.[1] ?? '') !== '' ||
    rule_pattern.test(line) ||
    quote_pattern.test(line) ||
    list_pattern.test(line)
  )
}

function code_fenced(
  lines: readonly string[],
  start: number,
  fence: RegExpExecArray,
  out: Block[],
): number {
  const indent = (fence[1] ?? '').length
  const mark = fence[2] ?? ''
  assert(mark.length >= 3, 'a fence is three marks or more')
  const language = (fence[3] ?? '').toLowerCase()
  const body: string[] = []
  let index = start + 1

  while (index < lines.length) {
    const line = lines[index] ?? ''
    const close = fence_close_pattern.exec(line)?.[1]

    if (close !== undefined && close[0] === mark[0] && close.length >= mark.length) {
      index += 1
      break
    }

    const leading = line.length - line.trimStart().length
    body.push(line.slice(Math.min(indent, leading)))
    index += 1
  }

  const known = language.length <= language_length_max && language_pattern.test(language)
  out.push({ kind: 'code', language: known ? language : null, text: body.join('\n') })
  return index
}

function quote_collect(lines: readonly string[], start: number, out: Block[]): number {
  const body: string[] = []
  let index = start

  while (index < lines.length) {
    const match = quote_pattern.exec(lines[index] ?? '')

    if (match === null) break

    body.push(match[1] ?? '')
    index += 1
  }

  assert(body.length >= 1, 'a quote has a line')
  out.push({ kind: 'quote', content: inline_parse(body.join('\n')) })
  return index
}

type ItemDraft = { marker: string; depth: number; lines: string[] }

function list_collect(lines: readonly string[], start: number, out: Block[]): number {
  const ordered = list_ordered(lines[start] ?? '')
  assert(ordered !== null, 'a list starts with an item')
  const drafts: ItemDraft[] = []
  let index = start

  while (index < lines.length) {
    const line = lines[index] ?? ''
    const match = list_pattern.exec(line)

    if (match !== null) {
      const depth = Math.min(list_depth_max, Math.floor((match[1] ?? '').length / 2))

      if (depth === 0 && list_ordered(line) !== ordered) break

      drafts.push({ marker: match[2] ?? '', depth, lines: [match[3] ?? ''] })
      index += 1
      continue
    }

    if (line.trim() === '') {
      const next = lines[index + 1]

      if (next === undefined || list_ordered(next) === null) break

      index += 1
      continue
    }

    const last = drafts.at(-1)

    if (last === undefined || block_opens(line) || !/^[ \t]/.test(line)) break

    last.lines.push(line.trimStart())
    index += 1
  }

  assert(drafts.length >= 1, 'a list has an item')
  const items = drafts.map((draft) => ({
    marker: /\d/.test(draft.marker) ? draft.marker : '•',
    depth: draft.depth,
    content: inline_parse(draft.lines.join('\n')),
  }))
  out.push({ kind: 'list', ordered, items })
  return index
}

function list_ordered(line: string): boolean | null {
  const match = list_pattern.exec(line)

  if (match === null) return null

  return /\d/.test(match[2] ?? '')
}

function table_collect(lines: readonly string[], start: number, out: Block[]): number {
  const end = table_end(lines, start)
  const source = lines.slice(start, end)
  const cells = table_cells(source)

  if (cells === null) {
    out.push({ kind: 'code', language: null, text: source.join('\n') })
    return end
  }

  const read = (text: string): Cell => {
    const content = inline_parse(text)
    return { content, length: inline_length(content) }
  }
  out.push({
    kind: 'table',
    head: cells.head.map(read),
    rows: cells.rows.map((row) => row.map(read)),
    align: cells.align,
  })
  return end
}

function paragraph_collect(lines: readonly string[], start: number, out: Block[]): number {
  let index = start + 1

  while (index < lines.length) {
    const line = lines[index] ?? ''

    if (line.trim() === '' || block_opens(line) || table_starts(lines, index)) break

    index += 1
  }

  const text = lines.slice(start, index).join('\n')
  assert(text.trim() !== '', 'a paragraph has words')
  out.push({ kind: 'paragraph', lead: false, content: inline_parse(text) })
  return index
}

function inline_length(content: readonly Inline[]): number {
  let length = 0

  for (const inline of content) {
    if (inline.kind === 'strong' || inline.kind === 'emphasis') {
      length += inline_length(inline.children)
    } else {
      length += inline.text.length
    }
  }

  return length
}

function inline_text(content: readonly Inline[]): string {
  return content
    .map((one) =>
      one.kind === 'strong' || one.kind === 'emphasis' ? inline_text(one.children) : one.text,
    )
    .join('')
}

export function inline_words(text: string): string {
  return inline_text(inline_parse(text))
}

type ParseFlags = {
  readonly strong: boolean
  readonly emphasis: boolean
  readonly links: boolean
}

const parse_all: ParseFlags = { strong: true, emphasis: true, links: true }

export function inline_parse(text: string): Inline[] {
  return inline_parse_flags(text, parse_all)
}

function inline_parse_flags(text: string, flags: ParseFlags): Inline[] {
  const out: Inline[] = []
  let start = 0
  let index = 0

  while (index < text.length) {
    const char = text[index]

    if (char === '`') {
      index = code_span_at(text, index)?.end ?? index + 1
      continue
    }

    if (flags.links && char === '[') {
      index = link_at(text, index, flags)?.end ?? index + 1
      continue
    }

    const span = char === '*' ? emphasis_at(text, index, flags) : null

    if (span === null) {
      index += 1
      continue
    }

    out.push(...leaf_parse_flags(text.slice(start, index), flags))
    const inner = text.slice(span.inner_start, span.inner_end)

    if (span.kind === 'strong_emphasis') {
      const children = inline_parse_flags(inner, {
        strong: false,
        emphasis: false,
        links: flags.links,
      })
      out.push({ kind: 'strong', children: [{ kind: 'emphasis', children }] })
    } else if (span.kind === 'strong') {
      const children = inline_parse_flags(inner, {
        strong: false,
        emphasis: flags.emphasis,
        links: flags.links,
      })
      out.push({ kind: 'strong', children })
    } else {
      const children = inline_parse_flags(inner, {
        strong: flags.strong,
        emphasis: false,
        links: flags.links,
      })
      out.push({ kind: 'emphasis', children })
    }

    index = span.end
    start = index
  }

  out.push(...leaf_parse_flags(text.slice(start), flags))
  assert(start <= text.length, 'the parse ends within the text')
  return out
}

type Span = {
  kind: 'strong' | 'emphasis' | 'strong_emphasis'
  inner_start: number
  inner_end: number
  end: number
}

const word_char = /[\p{L}\p{N}_]/u
const space_char = /\s/

function emphasis_at(text: string, index: number, flags: ParseFlags): Span | null {
  const before = text[index - 1]

  if (before === '*' || (before !== undefined && word_char.test(before))) return null

  if (text.startsWith('***', index)) {
    if (text[index + 3] === '*' || !flags.strong || !flags.emphasis) return null

    return emphasis_scan(text, index, '***', 'strong_emphasis', flags)
  }

  if (text.startsWith('**', index)) {
    if (!flags.strong) return null

    return emphasis_scan(text, index, '**', 'strong', flags)
  }

  if (!flags.emphasis) return null

  return emphasis_scan(text, index, '*', 'emphasis', flags)
}

function emphasis_scan(
  text: string,
  index: number,
  mark: '*' | '**' | '***',
  kind: Span['kind'],
  flags: ParseFlags,
): Span | null {
  const inner_start = index + mark.length
  const first = text[inner_start]

  if (first === undefined || space_char.test(first) || first === '*') return null

  const limit = Math.min(text.length, inner_start + inline_span_length_max)
  let at = inner_start

  while (at < limit) {
    if (text[at] === '`') {
      at = code_span_at(text, at)?.end ?? at + 1
      continue
    }

    if (flags.links && text[at] === '[') {
      const found = link_at(text, at, flags)

      if (found !== null) {
        at = found.end
        continue
      }
    }

    if (at > inner_start && emphasis_closes(text, at, mark)) {
      return { kind, inner_start, inner_end: at, end: at + mark.length }
    }

    at += 1
  }

  return null
}

function emphasis_closes(text: string, at: number, mark: '*' | '**' | '***'): boolean {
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

export function leaf_parse(text: string): Leaf[] {
  return leaf_parse_flags(text, parse_all)
}

function leaf_parse_flags(text: string, flags: ParseFlags): Leaf[] {
  const out: Leaf[] = []
  let start = 0
  let index = 0

  while (index < text.length) {
    const found = leaf_at(text, index, flags)

    if (found === null) {
      index += 1
      continue
    }

    assert(found.end > index, 'a found leaf has text')
    words_push(out, text.slice(start, index))

    if (found.leaf.kind === 'text') text_push(out, found.leaf.text)
    else out.push(found.leaf)

    index = found.end
    start = index
  }

  words_push(out, text.slice(start))
  return out
}

type Found = { leaf: Leaf; end: number }

const backticks_pattern = /`+/y
const link_pattern = /\[([^[\]\n]{0,512})\]\(([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)/y
const autolink_pattern = /<((?:https?:\/\/|mailto:)[^\s<>]{1,2048})>/iy
const url_pattern = /https?:\/\/[^\s<>"'`]{1,2048}/iy

function leaf_at(text: string, index: number, flags: ParseFlags): Found | null {
  const char = text[index]

  if (char === '`') return code_span_at(text, index)

  if (!flags.links) return null

  if (char === '[') return link_at(text, index, flags)

  if (char === '!' && text[index + 1] === '[') {
    const found = link_at(text, index + 1, flags)

    if (found === null || found.leaf.kind !== 'text') return found

    return { leaf: { kind: 'text', text: `!${found.leaf.text}` }, end: found.end }
  }

  if (char === '<') {
    autolink_pattern.lastIndex = index
    const match = autolink_pattern.exec(text)
    const href = match === null ? null : link_href(match[1] ?? '')

    if (match === null || href === null) return null

    return { leaf: { kind: 'link', text: match[1] ?? '', href }, end: index + match[0].length }
  }

  if ((char === 'h' || char === 'H') && !word_char.test(text[index - 1] ?? ' ')) {
    return url_at(text, index)
  }

  return null
}

function code_span_at(text: string, index: number): Found | null {
  backticks_pattern.lastIndex = index
  const run = backticks_pattern.exec(text)?.[0] ?? ''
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

      const kind = reference_test(inner) ? 'reference' : 'code'
      return { leaf: { kind, text: inner }, end: at + run.length }
    }

    at = text.indexOf(run, at + run.length + 1)
  }

  return null
}

function link_at(text: string, index: number, flags: ParseFlags): Found | null {
  const place = place_at(text, index)

  if (place !== null) return place

  link_pattern.lastIndex = index
  const match = link_pattern.exec(text)

  if (match === null) return null

  const end = index + match[0].length
  const href = link_href(match[2] ?? '')

  if (href === null && place_test(match[2] ?? '')) {
    return { leaf: place_words(match[1] ?? '', match[2] ?? ''), end }
  }

  if (href === null) return { leaf: { kind: 'text', text: match[0] }, end }

  const raw = (match[1] ?? '').trim()

  if (raw === '') return { leaf: { kind: 'link', text: href, href }, end }

  const children = inline_parse_flags(raw, {
    strong: flags.strong,
    emphasis: flags.emphasis,
    links: false,
  })
  const plain = inline_text(children)

  if (children.length === 1 && children[0]?.kind === 'text') {
    return { leaf: { kind: 'link', text: plain || href, href }, end }
  }

  return { leaf: { kind: 'link', text: plain || href, href, children }, end }
}

const place_link_pattern = new RegExp(place_link_source, 'uy')

function place_at(text: string, index: number): Found | null {
  place_link_pattern.lastIndex = index
  const match = place_link_pattern.exec(text)
  const place = match === null ? null : place_link_comment(match[1]!, match[2]!, match[3])

  if (match === null || place === null) return null

  return { leaf: { kind: 'place', text: place.text, place }, end: index + match[0].length }
}

const place_suffix_pattern = /(?::\d{1,9}(?:[:-]\d{1,9})?|#[\w-]{1,64})$/

function place_test(address: string): boolean {
  if (/^file:\/\/\/\S/i.test(address)) return true

  return reference_test(address.replace(place_suffix_pattern, ''))
}

function place_words(words: string, address: string): Leaf {
  let shown = words.trim()

  if (shown.length >= 3 && shown.startsWith('`') && shown.endsWith('`')) {
    const inner = shown.slice(1, -1).trim()

    if (inner !== '' && !inner.includes('`')) {
      return { kind: reference_test(inner) ? 'reference' : 'code', text: inner }
    }
  }

  if (shown === '') shown = address

  return { kind: reference_test(shown) || shown === address ? 'reference' : 'text', text: shown }
}

function url_at(text: string, index: number): Found | null {
  url_pattern.lastIndex = index
  const match = url_pattern.exec(text)

  if (match === null) return null

  let raw = match[0]

  while (raw.length > 0 && /[.,;:!?'"”’)\]]$/.test(raw)) {
    const closing = raw.endsWith(')')

    if (closing && count_of(raw, '(') >= count_of(raw, ')')) break

    raw = raw.slice(0, -1)
  }

  const href = link_href(raw)

  if (href === null) return null

  return { leaf: { kind: 'link', text: raw, href }, end: index + raw.length }
}

function count_of(text: string, char: string): number {
  let count = 0

  for (const each of text) if (each === char) count += 1

  return count
}

const link_protocols: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:'])

export function link_href(raw: string): string | null {
  if (raw.length === 0 || raw.length > link_href_length_max) return null

  if (/[\u0000- \u007f-\u009f\\]/.test(raw)) return null

  let url: URL

  try {
    url = new URL(raw)
  } catch {
    return null
  }

  if (!link_protocols.has(url.protocol)) return null

  if (url.username !== '' || url.password !== '') return null

  if (url.protocol !== 'mailto:' && url.hostname === '') return null

  assert(url.href.length > 0, 'a parsed address has a form')
  return url.href
}

const address_end_length_max = 24

export type AddressShown = { readonly start: string; readonly end: string }

export function address_shown(link: { text: string; href: string }): AddressShown | null {
  assert(link.href.length > 0, 'a link has an address')

  if (link_href(link.text) !== link.href || !/^https?:\/\//i.test(link.text)) return null

  const written = link.text.replace(/^https?:\/\//i, '')
  const place = (written.split(/[?#]/, 1)[0] ?? '').replace(/\/+$/, '')
  assert(place.length > 0, 'a web address names a host')
  const cut = Math.max(place.lastIndexOf('/'), place.length - address_end_length_max, 0)
  const shown = { start: place.slice(0, cut), end: place.slice(cut) }
  assert(shown.end.length <= address_end_length_max, 'the end kept whole is short')
  return shown.start === '' ? { start: shown.end, end: '' } : shown
}

export function slip_leaves(text: string): Leaf[] {
  if (text.length > markup_length_max) return [{ kind: 'text', text }]

  const out: Leaf[] = []
  words_push(out, text)
  assert(leaves_text(out) === text, 'a slip keeps every character')
  return out
}

export function leaves_text(leaves: readonly Leaf[]): string {
  return leaves.map((leaf) => leaf.text).join('')
}

function text_push(out: Leaf[], text: string): void {
  if (text === '') return

  const last = out.at(-1)

  if (last?.kind === 'text') {
    out[out.length - 1] = { kind: 'text', text: last.text + text }
    return
  }

  out.push({ kind: 'text', text })
}

const word_pattern = /\S+/g

function words_push(out: Leaf[], text: string): void {
  let last = 0

  for (const match of text.matchAll(word_pattern)) {
    const at = match.index
    const core = reference_core(match[0])

    if (core === null) continue

    text_push(out, text.slice(last, at + core.start))
    out.push({ kind: 'reference', text: match[0].slice(core.start, core.end) })
    last = at + core.end
  }

  assert(last <= text.length, 'references lie within the text')
  text_push(out, text.slice(last))
}

function reference_core(word: string): { start: number; end: number } | null {
  if (word.length > reference_length_max + 4) return null

  let start = 0
  let end = word.length

  while (start < end && '([{"\'“‘<'.includes(word[start] ?? '')) start += 1

  while (end > start && '.,;:!?"\'”’>'.includes(word[end - 1] ?? '')) end -= 1

  while (end > start && (word[end - 1] === ')' || word[end - 1] === ']')) {
    const core = word.slice(start, end)
    const open = word[end - 1] === ')' ? '(' : '['

    if (count_of(core, open) >= count_of(core, word[end - 1] ?? '')) break

    end -= 1

    while (end > start && '.,;:!?"\'”’'.includes(word[end - 1] ?? '')) end -= 1
  }

  if (!reference_test(word.slice(start, end))) return null

  return { start, end }
}

export function reference_pieces(text: string): string[] {
  const pieces: string[] = []
  let start = 0

  for (let index = 1; index < text.length; index += 1) {
    const before = text[index - 1] ?? ''
    const char = text[index] ?? ''
    const after_mark = '/._-:'.includes(before) && !'/._-:'.includes(char)
    const hump = /[a-z0-9]/.test(before) && /[A-Z]/.test(char)
    const room = pieces.length < reference_pieces_max - 1

    if ((after_mark || hump) && index - start >= 2 && room) {
      pieces.push(text.slice(start, index))
      start = index
    }
  }

  pieces.push(text.slice(start))
  assert(pieces.join('') === text, 'breaks add and drop nothing')
  assert(pieces.length <= reference_pieces_max, 'breaks are bounded')
  return pieces
}
