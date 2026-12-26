// Live words and sums. Goal: arithmetic over the visual's state and nothing else, so no words an
// agent writes can reach a name, run, or loop; what is no sum stays as it was written.

import { expect, test } from 'bun:test'
import { place_put, props_filled, text_filled } from './visual_live'

const state = {
  nights: 3,
  plan: 'Coast',
  on: true,
  off: false,
  list: ['a', 'b'],
  none: [],
  at: { x: 2 },
}
const say = (text: string) => text_filled(text, state).text

test('words and sums are filled from the state', () => {
  expect(say('${/plan}, ${/nights} nights')).toBe('Coast, 3 nights')
  expect(say('$${/nights * 1450.5}')).toBe('$4,351.5')
  expect(say('${(/nights + 1) * -2 / 4}')).toBe('-2')
  expect(say('${/at/x / 2 + /nights/1}')).toBe('4')
  expect(say('${round(/nights / 7, 2)} ${max(1, /nights, 2)}')).toBe('0.43 3')
  expect(say('${/list} ${/on} ${/off}')).toBe('a, b yes no')
  expect(
    props_filled({ a: [{ $calc: '/nights * 2' }], says: '${/plan}' }, state, ['says']),
  ).toEqual({
    a: [6],
    says: '${/plan}',
  })
})

test('what holds nothing yet is told of', () => {
  expect(text_filled('${/plan} ${/none} ${/gone} ${/off}', state).blank).toEqual(['/none', '/gone'])
})

test('anything but a sum stays as it was written', () => {
  for (const text of [
    '${HOME}', '${alert(1)}', '${constructor(1)}', '${/__proto__}', '${1 +}', '${/plan * 2}',
    '${this}', '${"a"}', `\${${'('.repeat(40)}1${')'.repeat(40)}}`,
  ]) {
    expect(say(text)).toBe(text)
  }
  expect(say('${1 / 0}')).toBe('')
  expect(props_filled({ $calc: 'fetch(1)' }, state)).toBe(null)
})

test('a place is set without changing what was held', () => {
  const next = place_put(state, '/at/y', 5)
  expect(next.at).toEqual({ x: 2, y: 5 })
  expect(state.at).toEqual({ x: 2 })
  expect(place_put({}, '/a/b', 1)).toEqual({ a: { b: 1 } })
})
