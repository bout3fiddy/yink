import { layout, prepare, type PreparedText } from '@chenglou/pretext'

export type FieldRoom = { font: string; line: number; width: number }

export function field_room(mirror: HTMLElement): FieldRoom {
  const style = getComputedStyle(mirror)
  const size = parseFloat(style.fontSize)
  const line = style.lineHeight === 'normal' ? size * 1.2 : parseFloat(style.lineHeight)
  const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  const width = mirror.clientWidth - pad
  return { font, line, width: Number.isFinite(width) ? Math.max(0, width) : 0 }
}

let kept: { words: string; font: string; prepared: PreparedText } | null = null

export function field_lines_past_one(words: string, room: FieldRoom): boolean {
  if (words === '') return false

  if (words.includes('\n')) return true

  if (room.width <= 0) return false

  if (kept === null || kept.words !== words || kept.font !== room.font) {
    const prepared = prepare(words, room.font, { whiteSpace: 'pre-wrap' })
    kept = { words, font: room.font, prepared }
  }

  return layout(kept.prepared, room.width, room.line).lineCount > 1
}
