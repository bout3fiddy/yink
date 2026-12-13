import { expect, test } from 'bun:test'
import {
  sketch_check,
  sketch_gathered,
  sketch_gathers_max,
  sketch_moves,
  sketch_present,
  sketch_read,
  sketch_role_ids,
  sketch_size_max,
} from './living_sketch'
import { script_source_bytes_max } from './board_script'

const id = 'shape:one'
const roles = { Guests: [id, 'shape:two'], Table: ['shape:table'] }
const rule = { source: 'board.end()', action: 'Arrange', roles, controls: ['Guests'] }
const read = (extra: object) => sketch_read({ sketch: { ...rule, ...extra } })

test('roles have distinct real ids and explicitly granted controls', () => {
  const valid = read({})
  expect(valid?.roles.get('shape:two')).toBe('Guests')
  expect(valid?.controls.has('Table')).toBe(false)
  const full = Array.from({ length: sketch_size_max }, (_, i) => 'shape:s' + i)
  expect(read({ roles: { Guests: full } })?.roles.size).toBe(sketch_size_max)
  for (const extra of [
    { roles: { Guests: [...full, id] } }, { roles: { Guests: [id, id] } },
    { roles: { ...roles, Second: [id] } }, { roles: { Guests: ['page:p'] } },
    { controls: ['constructor'] }, { writable: ['missing'] }, { roles: {} },
    { source: 'x'.repeat(script_source_bytes_max + 1) }, { source: '' }, { action: ' ' },
  ]) expect(read(extra)).toBeNull()
})

test('entry marks default to all controls and cannot grant new ones', () => {
  expect([...read({})!.starts]).toEqual(['Guests'])
  const limited = read({ controls: ['Guests', 'Table'], starts: ['Table'] })!
  expect([...limited.starts]).toEqual(['Table'])
  expect(limited.controls.has('Guests')).toBe(true)
  expect(read({ starts: [] })!.starts.size).toBe(0)
  for (const starts of ['Guests', ['Table'], ['Unknown'], null]) {
    expect(read({ starts })).toBeNull()
  }
})

test('only explicit writable roles can propose moves, one invalid part refuses the lot', () => {
  const sketch = read({ writable: ['Guests'] })!
  const move = { id, x: -40, y: 15, rotation: 0 }
  expect(sketch_moves(sketch, { update: [move] })).toEqual([move])
  expect(sketch_moves(read({})!, { update: [move] })).toBeNull()
  for (const bad of [null, {}, { remove: [id] }, { update: [move, move] },
    { update: [move, { id: 'shape:table', x: 8 }] }, { update: [{ id: 'shape:outside', y: 2 }] },
    { update: [{ id }] }, { update: [{ ...move, x: Infinity }] },
    { update: [{ ...move, opacity: 0 }] }, { update: [{ ...move, text: 'other' }] },
  ]) expect(sketch_moves(sketch, bad)).toBeNull()
})

test('sketch_check names the exact failing field and extracts role ids', () => {
  expect(sketch_present({})).toBe(false)
  expect(sketch_present({ sketch: null })).toBe(true)
  expect(sketch_role_ids({ sketch: rule })).toEqual([id, 'shape:two', 'shape:table'])

  const cases: [unknown, string][] = [
    [{ sketch: null }, 'meta.sketch must be an object'],
    [{ sketch: { ...rule, source: '' } }, 'meta.sketch.source'],
    [{ sketch: { ...rule, action: '  ' } }, 'meta.sketch.action'],
    [{ sketch: { ...rule, roles: {} } }, 'meta.sketch.roles must name at least one shape'],
    [{ sketch: { ...rule, roles: { Pad: [] } } }, 'meta.sketch.roles.Pad'],
    [{ sketch: { ...rule, roles: { Pad: ['page:p'] } } }, 'meta.sketch.roles.Pad'],
    [{ sketch: { ...rule, controls: ['Missing'] } }, 'meta.sketch.controls'],
    [{ sketch: { ...rule, writable: ['Missing'] } }, 'meta.sketch.writable'],
  ]
  for (const [meta, want] of cases) {
    const checked = sketch_check(meta)
    expect(checked.ok).toBe(false)
    if (!checked.ok) expect(checked.error).toContain(want)
  }
})

test('a gathered role names an area role, may take presses, and never proposes moves', () => {
  const sketch = read({ gather: { Pegs: 'Table' }, controls: ['Guests', 'Pegs'] })!
  expect([...sketch.gather]).toEqual([['Pegs', 'Table']])
  expect(sketch.controls.has('Pegs')).toBe(true)
  expect(read({ gather: { Guests: 'Table' } })!.gather.get('Guests')).toBe('Table')
  expect(read({})!.gather.size).toBe(0)
  const many = Object.fromEntries(
    Array.from({ length: sketch_gathers_max + 1 }, (_, i) => ['Role' + i, 'Table']),
  )
  const cases: [object, string][] = [
    [{ gather: ['Table'] }, 'meta.sketch.gather must map'],
    [{ gather: { Pegs: 'Missing' } }, 'meta.sketch.gather.Pegs must name an area role'],
    [{ gather: { Table: 'Table' } }, 'cannot gather into its own area'],
    [{ gather: many }, `more than ${sketch_gathers_max}`],
    [{ gather: { Pegs: 'Table' }, writable: ['Guests'] }, 'cannot be used with writable'],
    [{ gather: { Pegs: 'Table' }, starts: ['Pegs'], controls: ['Pegs'] }, 'meta.sketch.starts'],
  ]
  for (const [extra, want] of cases) {
    const checked = sketch_check({ sketch: { ...rule, ...extra } })
    expect(checked.ok).toBe(false)
    if (!checked.ok) expect(checked.error).toContain(want)
  }
})

test('marks centred inside an area join its role in page order, up to the bound', () => {
  const sketch = read({ gather: { Pegs: 'Table', Crumbs: 'Guests' } })!
  const areas = new Map([
    ['Table', [{ x: 0, y: 0, w: 100, h: 100 }]],
    ['Guests', [{ x: 50, y: 50, w: 100, h: 100 }, { x: 500, y: 500, w: 10, h: 10 }]],
  ])
  const marks = [
    { id: 'shape:in', cx: 10, cy: 90 },
    { id: 'shape:both', cx: 60, cy: 60 },
    { id: 'shape:second', cx: 505, cy: 505 },
    { id: 'shape:out', cx: 200, cy: 200 },
    { id, cx: 10, cy: 10 },
    { id: 'shape:in', cx: 10, cy: 90 },
  ]
  expect([...sketch_gathered(sketch, areas, marks)]).toEqual([
    ['shape:in', 'Pegs'], ['shape:both', 'Pegs'], ['shape:second', 'Crumbs'],
  ])
  expect(sketch_gathered(read({})!, areas, marks).size).toBe(0)
  const mark = (i: number) => ({ id: `shape:m${i}`, cx: 1, cy: 1 })
  const crowd = Array.from({ length: sketch_size_max }, (_, i) => mark(i))
  const taken = sketch_gathered(sketch, areas, crowd)
  expect(taken.size).toBe(sketch_size_max - sketch.roles.size)
  expect(taken.has('shape:m0')).toBe(true)
})
