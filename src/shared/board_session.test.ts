import { expect, test } from 'bun:test'
import { board_name_clean } from './board_session'

test('a board name keeps at least one visible character', () => {
  for (const blank of [
    '\u2060',
    '\u2060\u2060\u2060',
    '\u200b',
    '\u200c',
    '\u200d',
    '\u00ad',
    '\u2800',
    '\ufffc',
    '\u{13441}',
    '\u{1d159}',
  ]) {
    expect(board_name_clean(blank, 80)).toBeNull()
  }
  expect(board_name_clean('  Payments   map ', 80)).toBe('Payments map')
  const emoji = 'Plan \u{1f469}\u200d\u{1f4bb}'
  expect(board_name_clean(emoji, 80)).toBe(emoji)
  expect(board_name_clean('\ud83d', 80)).toBe('\ud83d')
})

test('a name of only combining marks is not a name', () => {
  for (const mark of ['\u0301', '\u0301\u0301', ' \u0301 ', '\u200b\u0301', '\u0946']) {
    expect(board_name_clean(mark, 80)).toBeNull()
  }
  expect(board_name_clean('e\u0301clair', 80)).toBe('e\u0301clair')
  expect(board_name_clean('\u0928\u092e\u0938\u094d\u0924\u0947', 80)).toBe(
    '\u0928\u092e\u0938\u094d\u0924\u0947',
  )
})
