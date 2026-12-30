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

test('an invalid sketch edit names the requirement not a changed drawing', async () => {
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { BoardRegistry } = await import('./board_registry')
  const { whiteboard_route } = await import('./http_whiteboard')
  const { sketches_route } = await import('./http_sketches')
  const key = '4'.repeat(64)
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const ask = (action: string, token: string, value?: unknown) => {
    const raw = value === undefined ? undefined : JSON.stringify(value)
    return new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
      method: raw ? 'POST' : 'GET', body: raw,
      headers: {
        authorization: `Bearer ${token}`, 'x-board-owner': 'sketch-test-owner',
        ...(raw && { 'content-type': 'application/json',
          'content-length': `${Buffer.byteLength(raw)}` }),
      },
    })
  }
  const link = await whiteboard_route(
    ask('link', key, { owner: 'sketch-test-owner', protocol: whiteboard_protocol }),
    registry, 'default', key, true,
  )
  const { session, token } = (await link.json()) as { session: string; token: string }
  try {
    const scene = async () => (await (await whiteboard_route(
      ask(`native/scene?session=${session}`, token), registry, session, key, true,
    )).json()) as { base_sequence: number; records: SceneRecord[] }
    const first = await scene()
    const page = first.records.find((record) => record.typeName === 'page')!
    const roles = { Place: ['shape:new-pad'], Free: ['shape:new-free'] }
    const seeded = await whiteboard_route(ask(`native/edit?session=${session}`, token, {
      request_id: 'sketch_test_0001', base_sequence: first.base_sequence,
      adds: [{ ...shape, id: 'shape:new-owner', parentId: page.id,
          meta: { sketch: { ...sketch, roles } } },
        { ...shape, id: 'shape:new-pad', parentId: page.id },
        { ...shape, id: 'shape:new-free', parentId: page.id }],
      updates: [], deletes: [],
    }), registry, session, key, true)
    expect(seeded.status).toBe(200)
    const minted = new Map(((await seeded.json()).minted as { placeholder: string; id: string }[])
      .map((entry) => [entry.placeholder, entry.id]))
    const ids = ['shape:new-owner', 'shape:new-pad', 'shape:new-free']
      .map((placeholder) => minted.get(placeholder)!)
    const current = await scene()
    const revision = document_hash(current.records.filter((record) => ids.includes(record.id)))
    const post = (edit: unknown) => {
      const raw = JSON.stringify({ id: ids[0], revision, edit })
      return sketches_route(new Request(
        `http://127.0.0.1/api/sketches?session=${session}`,
        { method: 'POST', body: raw, headers: {
          'content-type': 'application/json', 'content-length': `${Buffer.byteLength(raw)}`,
        } },
      ), registry, session)
    }
    const refused = await post({ update: [{ id: ids[2], x: 42 }] })
    expect(refused.status).toBe(400)
    const said = (await refused.json()) as { code: string; message: string }
    expect(said.code).not.toBe('changed')
    expect(said.message.toLowerCase()).toContain('writable')
    const malformed = await post({ update: [{ id: ids[1], x: 'far' }] })
    expect(malformed.status).toBe(400)
    expect(((await malformed.json()) as { message: string }).message).toContain('x is a number')
  } finally {
    registry.close()
  }
})
