import { expect, test } from 'bun:test'
import { TLDOCUMENT_ID } from '@tldraw/tlschema'
import { scene_record_bytes_max } from '../shared/constants'
import type { SceneRecord } from './native_room_view'
import { scene_request_parse, type SceneRequest } from './native_scene_request'

const page_id = 'page:native'

type Options = { parent?: string }

function shape(id: string, type: string, options: Options): SceneRecord {
  const parentId = options.parent ?? page_id
  return { id, typeName: 'shape', type, x: 0, y: 0, parentId, meta: {}, props: {} }
}

function geo(id: string, options: Options = {}): SceneRecord {
  return shape(id, 'geo', options)
}

function arrow(id: string, options: Options = {}): SceneRecord {
  return shape(id, 'arrow', options)
}

function binding(id: string, from_id: string, to_id: string, terminal: 'start' | 'end') {
  const props = {
    terminal,
    normalizedAnchor: { x: 0.5, y: 0.5 },
    isExact: false,
    isPrecise: false,
    snap: 'none',
  }
  return { id, typeName: 'binding', type: 'arrow', fromId: from_id, toId: to_id, meta: {}, props }
}

function adds(...records: SceneRecord[]): SceneRequest {
  return { adds: records, updates: [], deletes: [] }
}

const hostile: { name: string; value: unknown }[] = [
  { name: 'not an object', value: 'shapes' },
  { name: 'empty', value: { adds: [], updates: [], deletes: [] } },
  { name: 'missing list', value: { adds: [] } },
  {
    name: 'too many',
    value: adds(...Array.from({ length: 801 }, (_, i) => geo(`shape:new-${i}`))),
  },
  { name: 'chosen id', value: adds(geo('shape:mine')) },
  {
    name: 'page record',
    value: adds({ ...geo('shape:new-p'), id: 'page:new-p', typeName: 'page' }),
  },
  { name: 'type name lies', value: adds({ ...geo('shape:new-t'), typeName: 'binding' }) },
  { name: 'no type', value: adds({ ...geo('shape:new-t'), type: '' }) },
  { name: 'parent kind', value: adds(geo('shape:new-q', { parent: 'binding:x' })) },
  { name: 'unknown placeholder', value: adds(geo('shape:new-r', { parent: 'shape:new-none' })) },
  {
    name: 'binding to page',
    value: adds(arrow('shape:new-s'), binding('binding:new-s', 'shape:new-s', page_id, 'end')),
  },
  { name: 'duplicate', value: adds(geo('shape:new-d'), geo('shape:new-d')) },
  {
    name: 'update placeholder',
    value: {
      adds: [],
      updates: [{ record: geo('shape:new-u'), base_hash: '0'.repeat(64) }],
      deletes: [],
    },
  },
  {
    name: 'bad base hash',
    value: { adds: [], updates: [], deletes: [{ id: 'shape:x', base_hash: 'x' }] },
  },
  {
    name: 'delete document',
    value: { adds: [], updates: [], deletes: [{ id: TLDOCUMENT_ID, base_hash: '0'.repeat(64) }] },
  },
  {
    name: 'oversize',
    value: adds({ ...geo('shape:new-o'), meta: { text: 'x'.repeat(scene_record_bytes_max) } }),
  },
  {
    name: 'aggregate byte limit exceeded before the final record',
    value: adds(...Array.from({ length: 19 }, (_, i) => ({
      ...geo(`shape:new-${i}`), meta: { note: 'w'.repeat(60_000) },
    }))),
  },
  { name: 'deep', value: adds({ ...geo('shape:new-n'), meta: nested(40) }) },
  {
    name: 'proto key',
    value: adds(
      JSON.parse(
        '{"id":"shape:new-v","typeName":"shape","type":"geo",' +
          '"parentId":"page:native","__proto__":{}}',
      ),
    ),
  },
  { name: 'not finite', value: adds({ ...geo('shape:new-f'), x: Number.NaN }) },
  { name: 'not plain', value: adds({ ...geo('shape:new-g'), meta: { at: new Date(0) } }) },
]

test('a record may leave out what the board fills in, and nothing it cannot', () => {
  const hash = '0'.repeat(64)
  const parsed = scene_request_parse({
    adds: [{ id: 'shape:new-a', type: 'geo' }],
    updates: [
      { record: { id: 'shape:kept', type: 'geo', x: 4 }, base_hash: hash },
      { record: { id: 'binding:kept', type: 'arrow', props: { isExact: true } }, base_hash: hash },
    ],
    deletes: [],
  })
  expect(parsed.ok).toBe(true)

  if (parsed.ok) {
    expect(parsed.request.adds[0]).toEqual({ id: 'shape:new-a', typeName: 'shape', type: 'geo' })
    expect(parsed.request.updates.map((u) => u.record.typeName)).toEqual(['shape', 'binding'])
  }

  const unbound = { id: 'binding:new-b', type: 'arrow', fromId: 'shape:new-a' }
  const untyped = { record: { id: 'shape:kept', x: 4 }, base_hash: hash }
  expect(scene_request_parse(adds(geo('shape:new-a'), unbound as never)).ok).toBe(false)
  expect(scene_request_parse({ adds: [], updates: [untyped], deletes: [] }).ok).toBe(false)
})

function nested(depth: number): unknown {
  let value: unknown = 'leaf'

  for (let level = 0; level < depth; level += 1) value = { value }

  return value
}

test('hostile requests are rejected before planning, with a reason', () => {
  for (const item of hostile) {
    const parsed = scene_request_parse(item.value)
    expect([item.name, parsed.ok]).toEqual([item.name, false])

    if (!parsed.ok) expect(parsed.errors.length).toBeGreaterThan(0)
  }

  expect(scene_request_parse(adds(geo('shape:new-ok'))).ok).toBe(true)

  const large = { ...geo('shape:new-l'), meta: { text: 'x'.repeat(scene_record_bytes_max - 1024) } }
  expect(scene_request_parse(adds(large)).ok).toBe(true)
})

test('living sketches validate roles, placeholders and JS syntax without running code', () => {
  const sketch = (extra: Record<string, unknown> = {}) => ({
    action: 'Play',
    source: 'board.on("tap", ({ id }) => board.label(id, "ok"))',
    roles: { Pad: ['shape:new-pad'] },
    controls: ['Pad'],
    writable: [],
    ...extra,
  })
  const ok = scene_request_parse(
    adds(geo('shape:new-pad'), { ...geo('shape:new-cap'), meta: { sketch: sketch() } }),
  )
  expect(ok.ok).toBe(true)

  let ran = false
  ;(globalThis as Record<string, unknown>).__sketch_parse_probe = () => {
    ran = true
  }
  const probe_cap = {
    ...geo('shape:new-cap'),
    meta: { sketch: sketch({ source: 'globalThis.__sketch_parse_probe()' }) },
  }
  expect(scene_request_parse(adds(geo('shape:new-pad'), probe_cap)).ok).toBe(true)
  expect(ran).toBe(false)
  delete (globalThis as Record<string, unknown>).__sketch_parse_probe

  const with_sketch = (extra: Record<string, unknown>) => ({
    ...geo('shape:new-cap'),
    meta: { sketch: sketch(extra) },
  })
  const bad_cases: [string, SceneRecord[], string][] = [
    ['missing placeholder', [with_sketch({})], 'does not add'],
    ['owner in roles', [with_sketch({ roles: { Pad: ['shape:new-cap'] } })], 'own id'],
    ['syntax error', [geo('shape:new-pad'), with_sketch({ source: 'function (' })], 'syntax error'],
    [
      'brace escape',
      [geo('shape:new-pad'), with_sketch({ source: '} catch (e) {} try {' })],
      'syntax error',
    ],
    [
      'unknown control',
      [geo('shape:new-pad'), with_sketch({ controls: ['Nope'] })],
      'meta.sketch.controls',
    ],
  ]
  for (const [label, recs, want] of bad_cases) {
    const parsed = scene_request_parse(adds(...recs))
    expect([label, parsed.ok]).toEqual([label, false])
    if (!parsed.ok) expect(parsed.errors.join(' ')).toContain(want)
  }
})

test('updates may name placeholder-shaped records that guests cannot create', async () => {
  const hash = '0'.repeat(64)
  const sketch = { action: 'Play', source: 'board.on("tap", () => {})',
    roles: { Pad: ['shape:new-foo'] }, controls: ['Pad'], writable: [] }
  const parsed = scene_request_parse({
    adds: [],
    updates: [
      { record: { id: 'shape:kept', type: 'geo', parentId: 'shape:new-foo' }, base_hash: hash },
      { record: { id: 'binding:kept', type: 'arrow', fromId: 'shape:new-foo',
        toId: 'shape:kept' }, base_hash: hash },
      { record: { id: 'shape:sketch', type: 'geo', meta: { sketch } }, base_hash: hash },
    ],
    deletes: [],
  })
  expect(parsed.ok).toBe(true)

  const { createTLSchema, toRichText } = await import('tldraw')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { Board } = await import('./board')
  const room_shape = (id: string, parent_id: string, x: number) => ({
    id, typeName: 'shape', type: 'geo', x, y: 0, rotation: 0, index: 'a1',
    parentId: parent_id, isLocked: false, opacity: 1, meta: {},
    props: {
      w: 100, h: 100, geo: 'rectangle', dash: 'draw', growY: 0, flipX: false,
      flipY: false, url: '', scale: 1, color: 'black', labelColor: 'black',
      fill: 'none', size: 'm', font: 'draw', align: 'middle',
      verticalAlign: 'middle', richText: toRichText(''),
    },
  })
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  const board = Board.open({ disk, time: new VirtualTime() })
  const socket = { readyState: 1, send(_s: string) {}, close() { this.readyState = 3 } }
  try {
    const page = board.native.scene_read().records.find((r) => r.typeName === 'page')!
    const guest = { id: '0123456789abcdef', name: 'Guest' }
    expect(board.session_open('g', 'draw', socket, guest)).toBe(true)
    const connect = { type: 'connect', connectRequestId: 'c', lastServerClock: 0,
      protocolVersion: 8, schema: createTLSchema().serialize() }
    board.session_message('g', socket, JSON.stringify(connect))
    const first = room_shape('shape:first', page.id, 0)
    const second = room_shape('shape:second', page.id, 50)
    const planted = room_shape('shape:new-foo', page.id, 20)
    const link = { id: 'binding:new-foo', typeName: 'binding', type: 'arrow',
      fromId: first.id, toId: second.id, meta: {},
      props: { terminal: 'start', normalizedAnchor: { x: 0.5, y: 0.5 },
        isExact: false, isPrecise: false, snap: 'none' } }
    const diff = {
      [first.id]: ['put', first], [second.id]: ['put', second],
      [planted.id]: ['put', planted], [link.id]: ['put', link],
    }
    board.session_message('g', socket, JSON.stringify({ type: 'push', clientClock: 1, diff }))
    const ids = board.native.scene_read().records.map((record) => record.id)
    expect(ids).toContain('shape:first')
    expect(ids).not.toContain('shape:new-foo')
    expect(ids).not.toContain('binding:new-foo')
  } finally {
    board.destroy()
  }
})

test('a record with metadata must carry a JSON object', async () => {
  const hash = '0'.repeat(64)
  const bad_metas: unknown[] = [null, [], 'words', 7, true]
  for (const [index, meta] of bad_metas.entries()) {
    const added = scene_request_parse(adds({ ...geo(`shape:new-meta-${index}`), meta }))
    expect([meta, added.ok]).toEqual([meta, false])
    if (!added.ok) expect(added.errors.join(' ')).toContain('meta')
  }

  for (const record of [
    { id: 'shape:kept', type: 'geo', meta: null },
    { id: 'binding:kept', type: 'arrow', fromId: 'shape:a', toId: 'shape:b', meta: [] },
    { id: 'page:kept', name: 'Kept', meta: 'words' },
  ]) {
    const updated = scene_request_parse({
      adds: [],
      updates: [{ record, base_hash: hash }],
      deletes: [],
    })
    expect([record.id, updated.ok]).toEqual([record.id, false])
    if (!updated.ok) expect(updated.errors.join(' ')).toContain('meta')
  }

  expect(scene_request_parse(adds(geo('shape:new-meta-ok'))).ok).toBe(true)
  expect(scene_request_parse({
    adds: [],
    updates: [{ record: { id: 'shape:kept', type: 'geo', x: 5 }, base_hash: hash }],
    deletes: [],
  }).ok).toBe(true)

  const { record_schema_problem } = await import('./canvas_records')
  const props = {
    w: 100, h: 100, geo: 'rectangle', dash: 'draw', growY: 0, flipX: false, flipY: false,
    url: '', scale: 1, color: 'black', labelColor: 'black', fill: 'none', size: 'm',
    font: 'draw', align: 'middle', verticalAlign: 'middle',
    richText: { type: 'doc', content: [{ type: 'paragraph' }] },
  }
  const linked = {
    id: 'binding:native', typeName: 'binding', type: 'arrow', fromId: 'shape:a', toId: 'shape:b',
    props: {
      terminal: 'start', normalizedAnchor: { x: 0.5, y: 0.5 }, isExact: false, isPrecise: false,
      snap: 'none',
    },
  }
  const shape = {
    id: 'shape:native', typeName: 'shape', type: 'geo', x: 0, y: 0, rotation: 0,
    index: 'a1', parentId: 'page:native', isLocked: false, opacity: 1, props,
  }
  const page = { id: 'page:native', typeName: 'page', name: 'Page', index: 'a1' }
  for (const meta of bad_metas) {
    expect(record_schema_problem({ ...shape, meta } as never)).not.toBeNull()
    expect(record_schema_problem({ ...linked, meta } as never)).not.toBeNull()
    expect(record_schema_problem({ ...page, meta } as never)).not.toBeNull()
  }
  expect(record_schema_problem({ ...shape, meta: {} } as never)).toBeNull()
  expect(record_schema_problem({ ...linked, meta: {} } as never)).toBeNull()
  expect(record_schema_problem({ ...page, meta: {} } as never)).toBeNull()
})
