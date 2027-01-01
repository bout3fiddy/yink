import { place_named } from '../shared/shape_comments'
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
  expect(one({ type: 'Number', props: { label: 'x', value: 1e300 } }).ok).toBe(false)
})

test('a prop that means nothing is left aside', () => {
  expect(one({ type: 'Words', props: { text: 'x', onClick: 'y' } }).ok).toBe(true)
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
    Array.from({ length: 16 }, (_, i) => [`d${i}`, i < 15 ? holds(`d${i + 1}`) : words]),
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

const build = (elements: object, rest: object = {}) =>
  visual_read(JSON.stringify({ root: 'a', elements, ...rest }), { builds: true })
const box = (...children: string[]) => ({ type: 'Box', props: {}, children })
const send = { type: 'Send', props: { ask: 'Which one?', says: '${/pick}, ${/n} of them' } }

test('smaller parts read only where they are switched on', () => {
  expect(one({ type: 'Box' }).ok).toBe(false)
  expect(build({ a: { type: 'Box' } }).ok).toBe(true)
})

test('what is set starts as it is shown, and a Send knows what it waits for', () => {
  const read = build({
    a: box('b', 'c', 'd', 'e'),
    b: { type: 'Slider', props: { label: 'How many', bind: '/n', min: 2, max: 9 } },
    c: { type: 'Field', props: { label: 'Note', bind: '/note', optional: true } },
    d: send,
    e: { ...send, props: { ...send.props, says: 'None' } },
  })
  expect(read).toMatchObject({ ok: true, spec: { state: { n: 2 } } })
  if (!read.ok) throw new Error(read.problem)
  expect([...read.optional]).toEqual(['/note'])
  expect(read.labels.get('/n')).toBe('How many')
  expect([...read.heads]).toEqual(['d'])
})

test('a picture names the shapes it is of, and one named badly is still shown', () => {
  const picture = (of: string) =>
    build({ a: { type: 'Picture', props: { hash: 'a'.repeat(64), alt: 'The dial', of } } }).ok
  expect(picture('shape:b shape:a')).toBe(true)
  expect(picture('the dial')).toBe(true)
  expect(place_named('The dial', 'shape:b shape:a')).toEqual({
    ids: ['shape:a', 'shape:b'], text: 'The dial',
  })
  expect(place_named('The dial', 'board:0123456789abcdef shape:a @12')).toEqual({
    ids: ['shape:a'], text: 'The dial', line: 12, board: '0123456789abcdef',
  })
  expect(place_named('The dial', 'the dial')).toBeNull()
})

test('a button sets something or goes to a place, one of the two', () => {
  const button = (props: object) =>
    build({ a: { type: 'Button', props: { label: 'See the plan', ...props } } }).ok
  expect(button({ of: 'shape:a shape:b' })).toBe(true)
  expect(button({ of: 'board:0123456789abcdef shape:a' })).toBe(true)
  expect(button({ set: { '/pick': 1 } })).toBe(true)
  expect(button({ of: 'the plan' })).toBe(false)
  expect(button({ of: 'shape:a', set: { '/pick': 1 } })).toBe(false)
  expect(button({})).toBe(false)
})

test('nothing pressed stands inside something pressed, and no place is unsafe', () => {
  const option = { type: 'Option', props: { bind: '/pick', value: 'x' }, children: ['b'] }
  expect(build({ a: option, b: { type: 'Text', props: { text: 'x' } } }).ok).toBe(true)
  expect(build({ a: option, b: box('c'), c: send }).ok).toBe(false)
  for (const place of ['/__proto__/x', 'pick', '/a/../b', '']) {
    expect(build({ a: { ...option, props: { bind: place, value: 'x' }, children: [] } }).ok).toBe(
      false,
    )
    expect(build({ a: { type: 'Button', props: { label: 'x', set: { [place]: 1 } } } }).ok).toBe(
      false,
    )
  }
})

test('one being written shows its whole parts, and nothing of what is cut off', () => {
  const text = JSON.stringify({
    root: 'a', state: { pick: 'x' },
    elements: { a: box('b', 'c'), b: { type: 'Text', props: { text: 'One {"' } }, c: send },
  })
  const keys = (length: number) => {
    const read = visual_read(text.slice(0, length), { builds: true, writing: true })
    return read.ok ? Object.keys(read.spec.elements).sort().join('') : null
  }
  const seen = Array.from({ length: text.length + 1 }, (_, at) => keys(at))
  expect(seen.filter((one, at) => one !== seen[at - 1])).toEqual([null, 'a', 'ab', 'abc'])
  expect(visual_read(text.slice(0, -4), { builds: true }).ok).toBe(false)
})

test('a long label or option is drawn, not refused', () => {
  const long = 'x'.repeat(113)
  const props = { label: long, bind: '/way', options: [long, 'No'] }
  const spec = JSON.stringify({ root: 'a', elements: { a: { type: 'Choice', props } } })
  expect(visual_read(spec, { builds: true })).toMatchObject({ ok: true })
})

test('one bad part or look does not turn the whole visual into code', () => {
  const marks = [{ kind: 'box', x: 0, y: 0, w: 9, h: 9, fill: 'red' }]
  const elements = {
    a: { type: 'Column', props: { title: 'x'.repeat(113) }, children: ['b', 'c'] },
    b: { type: 'Drawing', props: { alt: 'A box', width: 360, height: 60, marks } },
    c: { type: 'Script' },
  }
  const got = visual_read(JSON.stringify({ root: 'a', elements }))
  if (!got.ok) throw new Error(got.problem)
  expect(got.spec.elements.b!.props.marks).toEqual([{ kind: 'box', x: 0, y: 0, w: 9, h: 9 }])
  expect(got.spec.elements.c!.type).toBe('Words')
  expect(visual_read(JSON.stringify({ root: 'c', elements })).ok).toBe(false)
})

test('a part over the child limit is left out, not the whole visual', () => {
  const items = Array.from({ length: 33 }, (_, at) => `w${at}`)
  const wide = {
    root: 'a',
    elements: {
      a: { type: 'Column', props: {}, children: ['ok', 'wide'] },
      ok: words,
      wide: { type: 'Column', props: {}, children: items },
      ...Object.fromEntries(items.map((key) => [key, words])),
    },
  }
  const got = read(wide)
  expect(got.ok).toBe(true)
  if (!got.ok) return
  expect(got.spec.elements.a).toBeDefined()
  expect(got.spec.elements.ok).toBeDefined()
  expect(got.spec.elements.wide!.type).toBe('Words')

  const almost = {
    root: 'a',
    elements: {
      a: { type: 'Column', props: {}, children: ['full'] },
      full: { type: 'Column', props: {}, children: items.slice(0, 32) },
      ...Object.fromEntries(items.slice(0, 32).map((key) => [key, words])),
    },
  }
  expect(read(almost).ok).toBe(true)

  const blind = read({
    root: 'a',
    elements: {
      a: { type: 'Column', props: {}, children: ['ok', 'bad'] },
      ok: words,
      bad: { type: 'Number', props: { label: 'n', value: 1 }, visible: { $state: '/n', gt: '2' } },
    },
  })
  expect(blind.ok).toBe(true)
  if (blind.ok) expect(blind.spec.elements.bad!.type).toBe('Words')
})

test('a part left out sets no starting state for what is drawn', () => {
  const slider = { type: 'Slider', props: { label: 'N', bind: '/x', min: 5, max: 9 } }
  const field = { type: 'Field', props: { label: 'Note', bind: '/x' } }
  const hidden = visual_read(JSON.stringify({
    root: 'a',
    elements: {
      a: { type: 'Column', props: {}, children: ['gone', 'f'] },
      gone: { type: 'Box', props: { title: 't'.repeat(2001) }, children: ['s'] },
      s: slider,
      f: field,
    },
  }), { builds: true })
  const seen = visual_read(JSON.stringify({
    root: 'a',
    elements: {
      a: { type: 'Column', props: {}, children: ['s', 'f'] },
      s: slider,
      f: field,
    },
  }), { builds: true })
  const calc = visual_read(JSON.stringify({
    root: 'a',
    elements: {
      a: { type: 'Box', props: {}, children: ['s', 'd'] },
      s: { type: 'Slider', props: { label: 'N', bind: '/n', min: 12, max: 90 } },
      d: {
        type: 'Drawing',
        props: {
          alt: 'dial', width: { $calc: '/n * 20' }, height: 60,
          marks: [{ kind: 'box', x: 0, y: 0, w: 9, h: 9 }],
        },
      },
    },
  }), { builds: true })
  expect(hidden.ok && seen.ok && calc.ok).toBe(true)
  if (!hidden.ok || !seen.ok || !calc.ok) throw new Error('all three read')
  expect(hidden.spec.state?.x).toBeUndefined()
  expect(seen.spec.state?.x).toBe(5)
  expect(calc.spec.state).toEqual({ n: 12 })
  expect(calc.spec.elements.d!.type).toBe('Drawing')
})
