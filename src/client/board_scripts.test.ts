// Goal: a stop that stands for its script's hidden shape comes and goes with the shape under it.
// Method: step what stands through a start, new words, a stop, and a start again mid-way.

import { expect, test } from 'bun:test'
import { revision_change } from './sketch_run'
import { activation, hides_take, standing_next, type Standing } from './board_scripts'

const stand = (said: string, phase: Standing['phase']) => new Map([['a', { said, phase }]])
const none = new Map<string, Standing>()

test('a standing stop comes, keeps its words as it goes, and can come again', () => {
  const coming = standing_next(none, new Map([['a', 'Stop']]))
  expect(coming).toEqual(stand('Stop', 'coming'))

  // New words do not start it coming again, and nothing new leaves the very same object.
  expect(standing_next(coming, new Map([['a', 'Bar 2']]))).toEqual(stand('Bar 2', 'coming'))
  const there = stand('Bar 2', 'there')
  expect(standing_next(there, new Map([['a', 'Bar 3']]))).toEqual(stand('Bar 3', 'there'))
  expect(standing_next(there, new Map([['a', 'Bar 2']])).get('a')).toBe(there.get('a'))

  const going = standing_next(there, new Map())
  expect(going).toEqual(stand('Bar 2', 'going'))
  expect(standing_next(going, new Map()).get('a')).toBe(going.get('a'))
  expect(standing_next(going, new Map([['a', 'Stop']]))).toEqual(stand('Stop', 'coming'))
  expect(standing_next(none, new Map())).toEqual(none)
})

test('a failed source awaits an explicit retry and permission follows its hash', () => {
  const prior = { failed: 'broken', hash: 'first' }
  expect(activation(prior, 'first', ['first'])).toBe(prior)
  expect(activation(undefined, 'first', ['first'])).toBe('start')
  expect(activation(prior, 'other', ['first'])).toBe('idle')
  expect(activation(prior, 'other', ['other'])).toBe('start')
})

test('only a read-only sketch can adopt changed inputs mid-run', () => {
  expect(revision_change('one', 'one', 0)).toBe('same')
  expect(revision_change('one', 'one', 2)).toBe('same')
  expect(revision_change('one', 'two', 0)).toBe('refresh')
  expect(revision_change('one', 'two', 1)).toBe('stale')
})

test('a script hides only shapes on the board, however many it names', () => {
  const editor = { getShape: (id: string) => (id.startsWith('shape:here') ? { id } : undefined) }
  const hidden = new Set<string>()
  for (let call = 0; call < 4; call += 1) {
    const ids = Array.from({ length: 256 }, (_, n) => `shape:gone-${call}-${n}`)
    hides_take(editor as never, hidden, [...ids.slice(1), `shape:here-${call % 2}`])
  }
  expect([...hidden].sort()).toEqual(['shape:here-0', 'shape:here-1'])
})
