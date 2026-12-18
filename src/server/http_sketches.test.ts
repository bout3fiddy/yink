import { expect, test } from 'bun:test'
import { document_hash } from '../shared/document_hash'
import { sketch_plan } from './http_sketches'
import { record_hash, type SceneRecord } from './native_room_view'

const roles = { Place: ['shape:a'], Line: ['shape:b'] }
const sketch = { roles, source: 'board.end()', writable: ['Place'], action: 'Move' }
const shape = { typeName: 'shape', type: 'geo', parentId: 'page:a' }
const caption = { ...shape, id: 'shape:caption', meta: { sketch } }
const a = { ...shape, id: 'shape:a', parentId: 'shape:g', x: 0 }
const b = { ...shape, id: 'shape:b', type: 'arrow' }
const group = { ...shape, id: 'shape:g', type: 'group' }
const link = { typeName: 'binding', type: 'arrow', fromId: b.id, toId: a.id, id: 'binding:l' }
const inputs = [caption, a, b, group, link]
const edit = { update: [{ id: a.id, x: 42 }] }
const body = { id: caption.id, revision: document_hash(inputs), edit }

function scene(records: SceneRecord[]) {
  const hashes = Object.fromEntries(records.map((r) => [r.id, record_hash(r)]))
  return { records, hashes, view_controls: null, base_sequence: 2 }
}

test('rebuild the move on the host and guard the caption, parents and connections', () => {
  const board = scene([...inputs, { ...shape, id: 'shape:extra' }])
  const plan = sketch_plan(board, body)!
  expect(plan.updates).toEqual([{ record: { ...a, x: 42 }, base_hash: board.hashes[a.id]! }])
  expect(plan.reads?.map((r) => r.id)).toEqual(inputs.map((r) => r.id))
  for (const changed of inputs) {
    const next = inputs.map((r) => r === changed ? { ...r, x: 17 } : r)
    expect(sketch_plan(scene(next), body)).toBeNull()
  }
  expect(sketch_plan(board, { ...body, edit: { update: [{ id: b.id, x: 5 }] } })).toBeNull()
})

test('even a fresh revision cannot move a locked, guest or cross-page selection', () => {
  const guest = { id: '0000000000000001', name: 'Jo' }
  for (const patch of [{ isLocked: true }, { parentId: 'page:other' }, { meta: { guest } },
    { parentId: 'shape:gone' }]) {
    const records = [caption, a, b, { ...group, ...patch }, link]
    const request = { ...body, revision: document_hash(records) }
    expect(sketch_plan(scene(records), request)).toBeNull()
  }
})

test('a group moves with all it holds, so not with a locked shape inside', () => {
  const moving = { ...caption, meta: { sketch: { ...sketch, roles: { Place: [group.id] } } } }
  const inner = { ...group, id: 'shape:inner', parentId: group.id }
  const request = {
    id: moving.id,
    revision: document_hash([moving, group]),
    edit: { update: [{ id: group.id, x: 42 }] },
  }
  for (const isLocked of [false, true]) {
    const held = { ...shape, id: 'shape:held', parentId: inner.id, isLocked }
    const plan = sketch_plan(scene([moving, group, inner, held]), request)
    expect(plan === null).toBe(isLocked)
  }
})
