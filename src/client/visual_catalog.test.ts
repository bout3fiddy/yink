// What an agent writes as a visual is read whole or not at all. Goal: every way to loop, grow,
// run or reach outside the parts is refused before json-render sees it.

import { expect, test } from 'bun:test'
import { visual_parts_max, visual_read } from './visual_catalog'

const words = { type: 'Words', props: { text: 'Tide' } }
const read = (spec: unknown) => visual_read(JSON.stringify(spec))
const one = (part: unknown, rest: object = {}) =>
  read({ root: 'a', elements: { a: part }, ...rest })

test('a composed visual reads, with a choice bound to its state', () => {
  const spec = {
    root: 'a',
    state: { by: 'Day' },
    elements: {
      a: { type: 'Column', props: { title: 'Tides' }, children: ['b', 'c'] },
      b: {
        type: 'Choice',
        props: { label: 'By', value: { $bindState: '/by' }, options: ['Day', 'Week'] },
      },
      c: { ...words, visible: { $state: '/by', eq: 'Day' } },
    },
  }
  expect(read(spec)).toMatchObject({ ok: true })
})

test('what is not a visual is refused', () => {
  expect(visual_read('{"root": "a", "elem').ok).toBe(false)
  expect(read(null).ok).toBe(false)
  expect(read({ root: 'b', elements: { a: words } }).ok).toBe(false)
  expect(read({ root: 'toString', elements: { a: words } }).ok).toBe(false)
  expect(one({ type: 'Script', props: {} }).ok).toBe(false)
  expect(one({ type: 'Words', props: { text: 'x', onClick: 'y' } }).ok).toBe(false)
  expect(one({ type: 'Number', props: { label: 'x', value: 1e300 } }).ok).toBe(false)
})

test('a loop, a part placed twice, too many and too deep are refused', () => {
  const holds = (...children: string[]) => ({ type: 'Column', props: {}, children })
  expect(one(holds('a')).ok).toBe(false)
  expect(read({ root: 'a', elements: { a: holds('b', 'b'), b: words } }).ok).toBe(false)
  expect(read({ root: 'a', elements: { a: { ...words, children: ['b'] }, b: words } }).ok).toBe(
    false,
  )
  const many = Object.fromEntries(
    Array.from({ length: visual_parts_max + 1 }, (_, i) => [`p${i}`, words]),
  )
  expect(read({ root: 'p0', elements: many }).ok).toBe(false)
  const deep = Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => [`d${i}`, i < 11 ? holds(`d${i + 1}`) : words]),
  )
  expect(read({ root: 'd0', elements: deep }).ok).toBe(false)
})

test('nothing runs and no state path leaves the state', () => {
  const press = { press: { action: 'setState', params: { statePath: '/a', value: 1 } } }
  expect(one({ ...words, on: press }).ok).toBe(false)
  expect(one({ ...words, watch: { '/a': press.press } }).ok).toBe(false)
  expect(one({ ...words, repeat: { statePath: '/a' } }).ok).toBe(false)
  expect(one({ type: 'Words', props: { text: { $computed: 'f' } } }).ok).toBe(false)
  for (const path of ['/__proto__/x', '/constructor/prototype', 'a', '/a/../b']) {
    const props = { label: 'x', value: { $bindState: path }, options: ['a', 'b'] }
    expect(one({ type: 'Choice', props }).ok).toBe(false)
  }
})

test('a chart gives every series a value for each place', () => {
  const chart = (props: object) =>
    one({
      type: 'Chart',
      props: { form: 'columns', x: ['a', 'b'], series: [{ name: 's', values: [1, 2] }], ...props },
    })
  expect(chart({}).ok).toBe(true)
  expect(chart({ x: ['a'] }).ok).toBe(false)
  expect(chart({ form: 'scatter' }).ok).toBe(false)
  expect(chart({ series: [{ name: 's', values: [1, -2] }] }).ok).toBe(false)
})
