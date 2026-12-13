import { expect, test } from 'bun:test'
import { sketch_moves, sketch_read, sketch_size_max } from './living_sketch'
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
