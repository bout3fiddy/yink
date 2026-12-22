import { expect, test } from 'bun:test'
import { clock_text, code_pieces, dedented } from './data_live_text'

test('a clock counts seconds, then hours, and never runs below nothing', () => {
  expect(clock_text(-5000)).toBe('0:00')
  expect(clock_text(65_000)).toBe('1:05')
  expect(clock_text(3_599_000)).toBe('59:59')
  expect(clock_text(3_660_000)).toBe('1 h 1 min')
})

test('code is told apart by its words and keeps every letter', () => {
  const line = "  const name = 'it''s' // the name, const 12"
  const pieces = code_pieces(line)
  expect(pieces.map((piece) => piece.text).join('')).toBe(line)
  expect(pieces.find((piece) => piece.text === 'const')!.kind).toBe('keyword')
  expect(pieces.at(-1)).toEqual({ text: '// the name, const 12', kind: 'comment' })
  expect(code_pieces('constant = 4').map((piece) => piece.kind)).toEqual(['', 'literal'])
  expect(code_pieces('')).toEqual([])
})

test('each stretch of code starts at the left edge with its inner steps kept', () => {
  const rows = [
    { text: 'src/a.ts', head: true },
    { text: '    if (a) {', head: false },
    { text: '', head: false },
    { text: '      go()', head: false },
    { text: '', head: true },
    { text: '  end()', head: false },
  ]
  expect(dedented(rows)).toEqual(['src/a.ts', 'if (a) {', '', '  go()', '', 'end()'])
})
