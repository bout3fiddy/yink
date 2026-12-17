// While the chat's edge is drawn, the thread keeps the line the reader is on where it was,
// and only what is on screen is laid out again. Each message off screen stands at the
// height its words will have at the new width, which Pretext works out from the words alone,
// without the page being laid out (https://github.com/chenglou/pretext). What is not words,
// as a picture, a table or code, keeps the height it had.
import { layout, prepare, type PreparedText } from '@chenglou/pretext'
import { assert } from '../shared/assert'

// Blocks whose words wrap with the width. Tables and code scroll sideways and keep theirs.
const wrapping = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, .chat-text, .chat__words'
const blocks = 'p, ul, ol, li, div, table, pre, blockquote, h1, h2, h3, h4, h5, h6'
const fixed = 'pre, table, .chat-table, .chat-code'

type Words = { prepared: PreparedText; inset: number; line: number; lines: number }
type Row = { row: HTMLElement; height: number; words: Words[] }
type Place = { at: HTMLElement; part: number; top: number }

export type ThreadHold = {
  // Called before and after the width changes: the place is taken, then given back.
  before: () => void
  after: (drawer_width: number) => void
  // The drag is over: every message is laid out at the width it ends at.
  end: () => void
}

// Words of one block, and how much narrower than the lane they are set.
function words_of(block: HTMLElement, lane_width: number): Words | null {
  const text = block.textContent?.trim() ?? ''

  if (text === '') return null

  const style = getComputedStyle(block)
  const size = parseFloat(style.fontSize)
  const line = style.lineHeight === 'normal' ? size * 1.2 : parseFloat(style.lineHeight)
  const spacing = style.letterSpacing === 'normal' ? 0 : parseFloat(style.letterSpacing)
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
  const width = block.clientWidth - pad
  const options = Number.isFinite(spacing) && spacing !== 0 ? { letterSpacing: spacing } : {}
  const prepared = prepare(text, font, options)
  const lines = layout(prepared, width, line).lineCount
  return { prepared, inset: lane_width - width, line, lines }
}

// The leaves of a message that wrap: blocks of words with no block inside them.
function row_of(row: HTMLElement, lane_width: number): Row {
  const words: Words[] = []

  for (const block of row.querySelectorAll<HTMLElement>(wrapping)) {
    if (block.closest(fixed) !== null || block.querySelector(blocks) !== null) continue

    const found = words_of(block, lane_width)

    if (found !== null) words.push(found)
  }

  return { row, height: row.getBoundingClientRect().height, words }
}

// A message's height at a lane width: as it was, plus the lines its words gain or lose.
export function row_height(row: Row, lane_width: number): number {
  let height = row.height

  for (const words of row.words) {
    const width = Math.max(1, lane_width - words.inset)
    height += (layout(words.prepared, width, words.line).lineCount - words.lines) * words.line
  }

  return Math.max(0, height)
}

// The part of a message the top of the thread cuts through, and how far into it, as a share
// of its height: kept as a share, a paragraph that wraps taller keeps its line in place.
function place_take(scroller: HTMLElement, rows: readonly HTMLElement[]): Place | null {
  const top = scroller.getBoundingClientRect().top

  for (const row of rows) {
    const box = row.getBoundingClientRect()

    if (box.bottom <= top + 1) continue

    const parts = [...row.querySelectorAll<HTMLElement>(blocks)].filter(
      (part) => part.querySelector(blocks) === null,
    )
    const at =
      parts.find((part) => part.getBoundingClientRect().bottom > top + 1) ?? row
    const seen = at.getBoundingClientRect()
    const part = seen.height > 0 ? Math.max(0, (top - seen.top) / seen.height) : 0
    return { at, part, top: seen.top - top + part * seen.height }
  }

  return null
}

// The scroll this makes is told to the thread in the next frame, before its animation
// callbacks: until then the thread knows the reader did not move (chat_pane.tsx).
function place_give(chat: HTMLElement, scroller: HTMLElement, place: Place) {
  const top = scroller.getBoundingClientRect().top
  const seen = place.at.getBoundingClientRect()
  const now = seen.top - top + place.part * seen.height
  const moved = now - place.top

  if (Math.abs(moved) < 0.5) return

  chat.dataset.holding = 'true'
  scroller.scrollTop += moved
  holding_ends(chat)
}

const holding = new WeakMap<HTMLElement, number>()

function holding_ends(chat: HTMLElement) {
  cancelAnimationFrame(holding.get(chat) ?? 0)
  holding.set(
    chat,
    requestAnimationFrame(() => {
      if (chat.dataset.resizing !== 'true') delete chat.dataset.holding
    }),
  )
}

// Near the newest, the thread follows the newest (chat_pane.tsx): no place is held.
function at_newest(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48
}

export function thread_hold(drawer: HTMLElement, dragging: boolean): ThreadHold | null {
  const chat = drawer.querySelector<HTMLElement>('.chat')
  const scroller = chat?.querySelector<HTMLElement>('.chat__scroll')
  const lane = scroller?.querySelector<HTMLElement>('.chat__lane')
  const log = lane?.querySelector<HTMLElement>('.chat__log')

  if (!chat || !scroller || !lane || !log) return null

  const rows = [...log.children].filter((row): row is HTMLElement => row instanceof HTMLElement)
  const lane_width = lane.clientWidth
  const lane_at = lane_width_at(drawer, scroller, lane)
  // Measured once, at the start, while every message is still laid out.
  const measured = dragging ? rows.map((row) => row_of(row, lane_width)) : []
  let place: Place | null = null

  // Each message stands at the height it has before it may be passed over, and the place is
  // held as it starts to be: as a message is contained, its margins no longer reach out.
  if (dragging) {
    const start = at_newest(scroller) ? null : place_take(scroller, rows)

    for (const row of measured) row.row.style.setProperty('--row-h', `${row.height}px`)

    chat.dataset.resizing = chat.dataset.holding = 'true'

    if (start !== null) place_give(chat, scroller, start)
  }

  const hold = {
    before() {
      place = at_newest(scroller) ? null : place_take(scroller, rows)
    },
    after(drawer_width: number) {
      const width = lane_at(drawer_width)

      for (const row of measured) {
        row.row.style.setProperty('--row-h', `${Math.round(row_height(row, width))}px`)
      }

      if (place !== null) place_give(chat, scroller, place)
    },
    end() {
      hold.before()
      delete chat.dataset.resizing

      for (const row of measured) row.row.style.removeProperty('--row-h')

      if (place !== null) place_give(chat, scroller, place)

      holding_ends(chat)
    },
  }
  return hold
}

// The lane's width once the drawer is a new width, worked out without laying the page out:
// the lane fills the thread inside its padding, up to its widest.
function lane_width_at(drawer: HTMLElement, scroller: HTMLElement, lane: HTMLElement) {
  const style = getComputedStyle(scroller)
  const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
  const gutter = drawer.getBoundingClientRect().width - (scroller.clientWidth - pad)
  const widest = parseFloat(getComputedStyle(lane).maxWidth)
  const lane_max = Number.isFinite(widest) ? widest : Infinity
  assert(gutter >= 0, 'the thread lies inside the drawer')
  return (drawer_to: number) => Math.max(0, Math.min(lane_max, drawer_to - gutter))
}
