// How many lines the words in the message field take, worked out from the words alone with
// Pretext (https://github.com/chenglou/pretext), so typing never asks the page to lay a copy
// of them out. The field sets its words as `white-space: pre-wrap` and
// `overflow-wrap: break-word`, as Pretext counts them.
import { layout, prepare, type PreparedText } from '@chenglou/pretext'

export type FieldRoom = { font: string; line: number; width: number }

// The field's width beside the controls, and its type, from the unseen mirror that stands there.
export function field_room(mirror: HTMLElement): FieldRoom {
  const style = getComputedStyle(mirror)
  const size = parseFloat(style.fontSize)
  const line = style.lineHeight === 'normal' ? size * 1.2 : parseFloat(style.lineHeight)
  const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  return { font, line, width: Math.max(0, mirror.clientWidth - pad) }
}

// The words last counted: a key pressed prepares them again, a change of width does not.
let kept: { words: string; font: string; prepared: PreparedText } | null = null

export function field_lines_past_one(words: string, room: FieldRoom): boolean {
  if (words === '') return false

  // A line break typed is a second line, wherever it is.
  if (words.includes('\n')) return true

  if (room.width <= 0) return false

  if (kept === null || kept.words !== words || kept.font !== room.font) {
    const prepared = prepare(words, room.font, { whiteSpace: 'pre-wrap' })
    kept = { words, font: room.font, prepared }
  }

  return layout(kept.prepared, room.width, room.line).lineCount > 1
}
