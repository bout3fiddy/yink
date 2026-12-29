import { answer_yes, yes_text_valid, yes_words, type YesAsk } from './answer_yes'
import { assert } from './assert'

export type DrawnAsk = YesAsk & { readonly free?: true }

export const drawn_asks_max = 8
export const drawn_says_max = 2_000
const fence_open_pattern = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/
const fence_close_pattern = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

export const drawn_ask_valid = (value: unknown): value is string =>
  yes_text_valid(value) && !value.startsWith('@')

type PartProps = { readonly ask?: unknown; readonly of?: unknown }
type Part = { readonly type?: unknown; readonly props?: PartProps | null } | null

function visual_blocks(text: string): string[] {
  assert(typeof text === 'string', 'an answer is text')
  if (!text.includes('```') && !text.includes('~~~')) return []
  const lines = text.replaceAll('\r\n', '\n').split('\n')
  const blocks: string[] = []
  let index = 0

  while (index < lines.length) {
    const open = fence_open_pattern.exec(lines[index] ?? '')

    if (open === null) {
      index += 1
      continue
    }

    const indent = (open[1] ?? '').length
    const mark = open[2] ?? ''
    assert(mark.length >= 3, 'a fence is three marks or more')
    const language = (open[3] ?? '').toLowerCase()
    const body: string[] = []
    index += 1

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

    if (language === 'visual') blocks.push(body.join('\n'))
  }

  assert(index === lines.length, 'the lines are read to the last')
  assert(blocks.length <= lines.length, 'at most one visual per line')
  return blocks
}

function block_parts(text: string): Part[] {
  let read: { elements?: Record<string, Part> } | null
  try {
    read = JSON.parse(text)
  } catch {
    return []
  }
  const elements = read === null || typeof read !== 'object' ? null : (read.elements ?? null)
  return elements === null || typeof elements !== 'object' ? [] : Object.values(elements)
}

export function drawn_parts(text: string): Part[] {
  assert(typeof text === 'string', 'an answer is text')
  const parts = visual_blocks(text).flatMap((body) => block_parts(body))
  assert(parts.length <= text.length, 'each part was written')
  return parts
}

function parts_asks(parts: readonly Part[]): DrawnAsk[] {
  const asks = parts.flatMap((part): DrawnAsk[] => {
    const ask = part?.props?.ask
    if (!drawn_ask_valid(ask)) return []
    if (part!.type === 'Ask') return [{ text: ask }]
    return part!.type === 'Send' ? [{ text: ask, free: true }] : []
  })
  assert(asks.length <= parts.length, 'a part asks one thing at most')
  assert(asks.every((ask) => ask.text !== ''), 'a question says something')
  return asks
}

const drawn_picture_pattern = /"hash"\s*:\s*"([0-9a-f]{64})"/gu

export function drawn_pictures(text: string): string[] {
  assert(typeof text === 'string', 'an answer is text')
  if (visual_blocks(text).length === 0) return []

  const hashes = [...text.matchAll(drawn_picture_pattern)].map((match) => match[1]!)
  assert(hashes.every((hash) => hash.length === 64), 'a picture is named by its hash')
  return hashes
}

const read_max = 64
const read = new Map<string, readonly DrawnAsk[]>()

export function drawn_asks(text: string): readonly DrawnAsk[] {
  if (!text.includes('```') && !text.includes('~~~')) return []

  const known = read.get(text)
  if (known !== undefined) return known

  const all = parts_asks(drawn_parts(text))
  const asks = all
    .filter((ask, at) => all.findIndex((one) => one.text === ask.text) === at)
    .slice(0, drawn_asks_max)
  read.set(text, asks)
  if (read.size > read_max) read.delete(read.keys().next().value!)
  assert(read.size <= read_max, 'few answers are remembered')
  return asks
}

export function drawn_reply(ask: string, said: string): string {
  assert(drawn_ask_valid(ask), 'a reply names its question')
  assert(said.trim() !== '' && said.length <= drawn_says_max, 'a reply says something')
  return `${ask} ${said.trim()}`
}

export type DrawnReplied = { readonly ask: string; readonly said: string }

export function drawn_replied(asks: readonly DrawnAsk[], text: string): DrawnReplied | null {
  assert(asks.length <= drawn_asks_max, 'an answer asks a few things')
  assert(typeof text === 'string', 'a reply is text')
  const plain = text.replace(/^\u200b/u, '')
  const known = [...asks].sort((a, b) => b.text.length - a.text.length)
  for (const ask of known) {
    if (!plain.startsWith(`${ask.text} `)) continue
    const said = plain.slice(ask.text.length + 1).trim()
    if (said !== '' && (ask.free === true || yes_words(ask).includes(said))) {
      return { ask: ask.text, said }
    }
  }
  return null
}

export function answer_asks(text: string): readonly DrawnAsk[] | null {
  assert(typeof text === 'string', 'an answer is text')
  const drawn = drawn_asks(text)
  assert(drawn.every((ask) => drawn_ask_valid(ask.text)), 'a question drawn can be told')
  return drawn.length > 0 ? drawn : (answer_yes(text)?.asks ?? null)
}
