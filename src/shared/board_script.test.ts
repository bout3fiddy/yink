import { expect, test } from 'bun:test'
import {
  budget_full,
  budget_spend,
  pose_back,
  points_keyed,
  script_edit_changes_max,
  script_props_bytes_max,
  script_edit_read,
  script_edits_burst_max,
  script_meta,
  script_meta_bytes_max,
  script_poses_max,
  script_read,
  script_request_read,
  script_scale_max,
  script_source_bytes_max,
  script_tone_read,
} from './board_script'

test('a shape carries a script as its text, known by its content', () => {
  const script = script_read({ script: { source: 'board.on("tap", () => {})' } })!
  expect(script.source).toBe('board.on("tap", () => {})')
  expect(script_read({ script: { source: 'board.on("tap", () => {})' } })!.hash).toBe(script.hash)
  expect(script_read({ script: { source: 'board.on("tap", () => 1)' } })!.hash).not.toBe(
    script.hash,
  )

  for (const meta of [
    null,
    'script',
    {},
    { script: null },
    { script: 'code' },
    { script: { source: 7 } },
    { script: { source: '  ' } },
    { script: { source: 'x'.repeat(script_source_bytes_max + 1) } },
  ]) {
    expect(script_read(meta)).toBeNull()
  }
})

test('an edit is taken whole and within bounds, or not at all', () => {
  expect(script_edit_read({ update: [{ id: 'shape:a', x: 1, text: 'Hi' }] })).toEqual({
    update: [{ id: 'shape:a', x: 1, text: 'Hi' }],
    remove: [],
    add: [],
  })
  const coloured = { id: 'shape:a', props: { color: 'red', points: [{ x: 0, y: 0 }] } }
  expect(script_edit_read({ update: [coloured] })?.update).toEqual([coloured])
  const add = { type: 'geo' as const, x: 0, y: 0, w: 40, h: 40, text: 'New' }
  expect(script_edit_read({ add: [add], remove: ['shape:b'] })?.add).toEqual([add])
  const many = Array.from({ length: script_edit_changes_max + 1 }, (_, n) => `shape:s${n}`)

  for (const edit of [
    null,
    [],
    {},
    { update: [] },
    { remove: many },
    { remove: ['circle'] },
    { remove: ['shape:a', 'shape:a'] },
    { update: [{ id: 'shape:a' }], remove: ['shape:a'] },
    { update: [{ id: 'shape:a', x: Infinity }] },
    { update: [{ id: 'shape:a', opacity: 2 }] },
    { update: [{ id: 'shape:a', meta: { script: { source: 'x' } } }] },
    { update: [{ id: 'shape:a', props: { text: 'words go as text' } }] },
    { update: [{ id: 'shape:a', props: { richText: {} } }] },
    { update: [{ id: 'shape:a', props: [] }] },
    { update: [{ id: 'shape:a', props: { note: 'x'.repeat(script_props_bytes_max) } }] },
    { update: [{ id: 'shape:a', text: 'x'.repeat(2001) }] },
    { add: [{ type: 'draw', x: 0, y: 0 }] },
    { add: [{ type: 'geo', x: 0 }] },
    { add: [{ type: 'geo', x: 0, y: 0, w: 0 }] },
    { update: [{ id: 'shape:a', x: 1 }], extra: true },
  ]) {
    expect(script_edit_read(edit)).toBeNull()
  }
})

test('sparse line points reach schema refusal without throwing', () => {
  const props = structuredClone({ points: Array(2) })
  const request = script_request_read({
    kind: 'edit',
    call: 1,
    edit: { update: [{ id: 'shape:a', props }] },
  })
  expect(request?.kind).toBe('edit')
  if (request?.kind !== 'edit') return

  expect(points_keyed(request.edit.update[0]!.props!)).toEqual({
    points: {
      a0: { id: 'a0', index: 'a0', x: undefined, y: undefined },
      a1: { id: 'a1', index: 'a1', x: undefined, y: undefined },
    },
  })
})

test('only the requests a page knows are read from a script', () => {
  expect(script_request_read({ kind: 'hide', ids: ['shape:a'] })).toEqual({
    kind: 'hide',
    ids: ['shape:a'],
  })
  expect(script_request_read({ kind: 'label', id: 'shape:a', text: null })).toEqual({
    kind: 'label',
    id: 'shape:a',
    text: null,
  })
  expect(script_request_read({ kind: 'choose', control: 'topic', value: 'tips' })).toEqual({
    kind: 'choose',
    control: 'topic',
    value: 'tips',
  })
  expect(script_request_read({ kind: 'look', ids: ['shape:a'] })).toEqual({
    kind: 'look',
    ids: ['shape:a'],
  })
  expect(script_request_read({ kind: 'look', ids: ['shape:a'], line: 120 })).toEqual({
    kind: 'look',
    ids: ['shape:a'],
    line: 120,
  })
  const edit = { kind: 'edit', call: 3, edit: { remove: ['shape:a'] } }
  expect(script_request_read(edit)).toMatchObject({ kind: 'edit', call: 3 })
  expect(script_request_read({ kind: 'failed', message: 7 })).toEqual({
    kind: 'failed',
    message: '7',
  })

  for (const sent of [
    null,
    'hide',
    { kind: 'fetch', url: 'http://example.com' },
    { kind: 'hide', ids: 'shape:a' },
    { kind: 'look', ids: ['page:page'] },
    { kind: 'look', ids: ['shape:a'], line: 0 },
    { kind: 'look', ids: ['shape:a'], line: 2.5 },
    { kind: 'look', ids: ['shape:a'], line: '12' },
    { kind: 'label', id: 'shape:a', text: 'x'.repeat(201) },
    { kind: 'choose', control: 'topic' },
    { kind: 'edit', call: 1.5, edit: { remove: ['shape:a'] } },
    { kind: 'edit', call: 1, edit: {} },
  ]) {
    expect(script_request_read(sent)).toBeNull()
  }
})

test('a choose value is kept whole or refused, never truncated', () => {
  const option = 'a'.repeat(40)
  expect(script_request_read({ kind: 'choose', control: 'view', value: option })).toEqual({
    kind: 'choose',
    control: 'view',
    value: option,
  })
  expect(
    script_request_read({ kind: 'choose', control: 'view', value: option + 'b' }),
  ).toBeNull()
})

test('undefined or missing entries in a script request are refused', () => {
  const missing = Array(1) as unknown[]
  const refused: unknown[] = [
    undefined,
    { kind: 'edit', call: 1, edit: { update: [undefined] } },
    { kind: 'edit', call: 1, edit: { add: [undefined] } },
    { kind: 'edit', call: 1, edit: { update: missing } },
    { kind: 'edit', call: 1, edit: { add: missing } },
    { kind: 'pose', poses: [undefined] },
    { kind: 'pose', poses: missing },
    { kind: 'grab', ids: [undefined] },
    { kind: 'grab', ids: missing },
  ]
  for (const request of refused) expect(script_request_read(request)).toBeNull()
})

test('a script that edits without pause is refused until time has passed', () => {
  let budget = budget_full(0)

  for (let edit = 0; edit < script_edits_burst_max; edit++) budget = budget_spend(budget, 0)!

  expect(budget_spend(budget, 0)).toBeNull()
  expect(budget_spend(budget, 50)).toBeNull()
  const later = budget_spend(budget, 100)!
  expect(later.tokens).toBeCloseTo(0)
  expect(budget_spend(later, 100)).toBeNull()
  expect(budget_spend(budget, 60_000)!.tokens).toBe(script_edits_burst_max - 1)
})

test('a tone is taken as asked with what was left out filled in, or not at all', () => {
  expect(script_tone_read({ hz: 440 })).toEqual({
    hz: 440,
    at: 0,
    for: 0.25,
    gain: 0.5,
    wave: 'sine',
  })
  const whole = { hz: 262, at: 1.5, for: 2, gain: 0, wave: 'square' as const }
  expect(script_tone_read(whole)).toEqual(whole)
  expect(script_request_read({ kind: 'tone', tone: { hz: 440 } })).toMatchObject({
    kind: 'tone',
    tone: { hz: 440, for: 0.25 },
  })
  expect(script_request_read({ kind: 'hush', ids: ['x'] })).toEqual({ kind: 'hush' })
  expect(script_request_read({ kind: 'end', ids: ['x'] })).toEqual({ kind: 'end' })

  for (const tone of [
    null,
    [],
    {},
    { hz: '440' },
    { hz: 19 },
    { hz: 20001 },
    { hz: Infinity },
    { hz: 440, at: -1 },
    { hz: 440, at: 601 },
    { hz: 440, for: 0 },
    { hz: 440, for: 31 },
    { hz: 440, gain: 1.1 },
    { hz: 440, wave: 'noise' },
    { hz: 440, url: 'https://example.com/a.mp3' },
  ]) {
    expect(script_tone_read(tone)).toBeNull()
    expect(script_request_read({ kind: 'tone', tone })).toBeNull()
  }
})

test('a pose says where and how shapes are shown, and nothing else about them', () => {
  const poses = [
    { id: 'shape:a', x: 1, y: -2.5, rotation: 0.5 },
    { id: 'shape:b' },
    { id: 'shape:c', scale: 2, opacity: 0 },
    { id: 'shape:d', scale: { x: -1, y: 0.5 }, opacity: 1 },
  ]
  expect(script_request_read({ kind: 'pose', poses })).toEqual({ kind: 'pose', poses })
  expect(poses.map(pose_back)).toEqual([false, true, false, false])
  expect(pose_back({ id: 'shape:a', x: undefined, scale: undefined })).toBe(true)
  expect(script_request_read({ kind: 'pose', poses: [] })).toEqual({ kind: 'pose', poses: [] })
  const many = (count: number) => Array.from({ length: count }, (_, n) => ({ id: `shape:s${n}` }))
  expect(script_request_read({ kind: 'pose', poses: many(script_poses_max) })).not.toBeNull()

  for (const refused of [
    undefined,
    { id: 'shape:a' },
    many(script_poses_max + 1),
    [null],
    [{ x: 1 }],
    [{ id: 'page:page', x: 1 }],
    [{ id: 'shape:a', x: Number.NaN }],
    [{ id: 'shape:a', y: 1e8 }],
    [{ id: 'shape:a', rotation: 'half' }],
    [{ id: 'shape:a', opacity: 1.5 }],
    [{ id: 'shape:a', opacity: -0.1 }],
    [{ id: 'shape:a', scale: 'twice' }],
    [{ id: 'shape:a', scale: Number.NaN }],
    [{ id: 'shape:a', scale: script_scale_max + 1 }],
    [{ id: 'shape:a', scale: { x: 2 } }],
    [{ id: 'shape:a', scale: { x: 2, y: 2, z: 2 } }],
    [{ id: 'shape:a', scale: { x: 2, y: -script_scale_max - 1 } }],
    [{ id: 'shape:a', scale: null }],
    [{ id: 'shape:a', text: 'words are the drawing’s' }],
    [{ id: 'shape:a', color: 'red' }],
  ]) {
    expect(script_request_read({ kind: 'pose', poses: refused })).toBeNull()
  }
})

test('a script grabs a bounded number of shapes', () => {
  const ids = Array.from({ length: 256 }, (_, n) => `shape:s${n}`)
  expect(script_request_read({ kind: 'grab', ids })).toEqual({ kind: 'grab', ids })
  expect(script_request_read({ kind: 'grab', ids: [] })).toEqual({ kind: 'grab', ids: [] })
  expect(script_request_read({ kind: 'grab', ids: [...ids, 'shape:more'] })).toBeNull()
  expect(script_request_read({ kind: 'grab' })).toBeNull()
})

test("a script is told a shape's meta, all but its script, within bounds", () => {
  const meta = { name: 'knob', script: { source: 'board.end()' }, view: { on_tap: null } }
  expect(script_meta(meta)).toEqual({ name: 'knob', view: { on_tap: null } })
  expect(script_meta(meta).view).not.toBe(meta.view)

  for (const none of [null, undefined, 'knob', ['knob'], 7]) expect(script_meta(none)).toEqual({})

  const fits = 'x'.repeat(script_meta_bytes_max - 20)
  const big = { name: 'knob', notes: 'x'.repeat(script_meta_bytes_max), after: 1 }
  expect(script_meta(big)).toEqual({ name: 'knob', after: 1 })
  expect(script_meta({ notes: fits, name: 'knob' })).toEqual({ notes: fits })
  expect(new TextEncoder().encode(JSON.stringify(script_meta({ a: fits, b: fits }))).length)
    .toBeLessThanOrEqual(script_meta_bytes_max)
  expect(script_meta({ ok: 'é'.repeat(script_meta_bytes_max / 2) })).toEqual({})

  const proto_meta = JSON.parse(
    '{"__proto__":{"script":{"source":"board.end()"}},"name":"knob"}',
  )
  const told_proto = script_meta(proto_meta)
  expect(Object.getPrototypeOf(told_proto)).toBe(Object.prototype)
  expect(Object.hasOwn(told_proto, '__proto__')).toBe(true)
  expect(told_proto.name).toBe('knob')
})

test('metadata is kept while its JSON fits the byte budget', () => {
  const one = { a: 'x'.repeat(script_meta_bytes_max - 8) }
  expect(new TextEncoder().encode(JSON.stringify(one)).length).toBe(script_meta_bytes_max)
  expect(script_meta(one)).toEqual(one)

  const two = { a: 'x'.repeat(1000), b: 'y'.repeat(1033) }
  expect(new TextEncoder().encode(JSON.stringify(two)).length).toBe(script_meta_bytes_max)
  expect(script_meta(two)).toEqual(two)

  const over = { a: 'x'.repeat(1000), b: 'y'.repeat(1034) }
  expect(new TextEncoder().encode(JSON.stringify(over)).length).toBe(script_meta_bytes_max + 1)
  expect(script_meta(over)).toEqual({ a: 'x'.repeat(1000) })
})

test('temporary paths accept points plus bounded palette and width, never markup', () => {
  const point = { x: 7, y: -3 }
  const line = [point, point]
  const read = (paths: unknown) => script_request_read({ kind: 'paths', paths })
  expect(read([line])).toEqual({
    kind: 'paths',
    paths: [{ points: line, color: 'green', width: 'medium' }],
  })
  expect(read([{ points: line, color: 'amber', width: 'thick' }])).toEqual({
    kind: 'paths',
    paths: [{ points: line, color: 'amber', width: 'thick' }],
  })
  expect(read([line, { points: line, color: 'rose', width: 'thin' }])).toEqual({
    kind: 'paths',
    paths: [
      { points: line, color: 'green', width: 'medium' },
      { points: line, color: 'rose', width: 'thin' },
    ],
  })
  expect(read([])).toEqual({ kind: 'paths', paths: [] })
  for (const bad of [
    null,
    [[]],
    [[point]],
    [Array(4097).fill(point)],
    Array(65).fill(line),
    [[point, { x: NaN, y: 1 }]],
    [[point, { ...point, html: '<svg>' }]],
    [[point, null]],
    [{ points: line, color: '#ff0000' }],
    [{ points: line, width: 9 }],
    [{ points: line, stroke: 'red' }],
    [{ points: [point] }],
  ]) expect(read(bad)).toBeNull()
})

test('a script request carries no attacker-owned array properties', () => {
  const hostile = <T extends object>(value: T, key: string, bad: unknown): T => {
    Object.defineProperty(value, key, { value: bad, enumerable: true, configurable: true })
    return value
  }
  const clean = (value: unknown) => {
    expect(Array.isArray(value)).toBe(true)
    const array = value as unknown[]
    expect(Object.getOwnPropertyDescriptor(array, 'map')).toBeUndefined()
    expect(array.map).toBe(Array.prototype.map)
  }

  const points = hostile([{ x: 0, y: 0 }, { x: 10, y: 10 }], 'map', 0)
  const paths = script_request_read({ kind: 'paths', paths: [{ points }] })
  expect(paths?.kind).toBe('paths')
  if (paths?.kind !== 'paths') return
  clean(paths.paths[0]!.points)

  const ids = hostile(['shape:a'], 'map', 0)
  for (const kind of ['hide', 'show', 'grab'] as const) {
    const read = script_request_read({ kind, ids })
    expect(read?.kind).toBe(kind)
    if (read && 'ids' in read) clean(read.ids)
  }
  const look = script_request_read({ kind: 'look', ids, line: 4 })
  expect(look?.kind).toBe('look')
  if (look?.kind === 'look') clean(look.ids)

  const update = hostile([{ id: 'shape:a', x: 1 }], 'map', 0)
  const remove = hostile(['shape:b'], 'map', 0)
  const add = hostile([{ type: 'geo', x: 0, y: 0, w: 10, h: 10 }], 'map', 0)
  const edit = script_request_read({ kind: 'edit', call: 1, edit: { update, remove, add } })
  expect(edit?.kind).toBe('edit')
  if (edit?.kind !== 'edit') return
  clean(edit.edit.update)
  clean(edit.edit.remove)
  clean(edit.edit.add)

  const poses = hostile([{ id: 'shape:a', x: 1 }], 'map', 0)
  const pose = script_request_read({ kind: 'pose', poses })
  expect(pose?.kind).toBe('pose')
  if (pose?.kind === 'pose') clean(pose.poses)
})

test('a script edit leaves a live component shape alone', async () => {
  const [{ edit_apply }, { script_edit_refused }] = await Promise.all([
    import('../client/board_scripts'),
    import('./board_script'),
  ])
  const shape = (id: string, meta: Record<string, unknown>) => ({
    id, type: 'geo', parentId: 'page:p', isLocked: false, x: 0, y: 0, props: {}, meta,
  })
  const shapes = new Map([
    ['shape:live', shape('shape:live', { live: { name: 'A.tsx', source: 'export default 1' } })],
    ['shape:plain', shape('shape:plain', {})],
    ['shape:group', shape('shape:group', {})],
  ])
  const editor = {
    getAncestorPageId: (s: { parentId: string }) => s.parentId,
    getCurrentPageId: () => 'page:p',
    getShape: (id: string) => shapes.get(id),
    getShapeAndDescendantIds: (ids: string[]) => {
      const held = new Set(ids)
      if (held.has('shape:group')) held.add('shape:live')
      return held
    },
    getBindingsInvolvingShape: () => [],
    isShapeOrAncestorLocked: (s: { isLocked: boolean }) => s.isLocked,
    markHistoryStoppingPoint: () => {},
    run: (fn: () => void) => fn(),
    updateShape: (change: { id: string; x?: number }) => {
      const held = shapes.get(change.id)
      if (held) Object.assign(held, change)
    },
    deleteShapes: (ids: string[]) => {
      for (const id of ids) shapes.delete(id)
    },
    createShape: () => {},
  }
  const refused = { ok: false, reason: script_edit_refused.shapes }
  const none = { update: [], add: [] }
  expect(edit_apply(editor as never, { ...none, remove: ['shape:live'] })).toEqual(refused)
  expect(edit_apply(editor as never, {
    update: [{ id: 'shape:live', x: 9 }],
    remove: [],
    add: [],
  })).toEqual(refused)
  expect(edit_apply(editor as never, { ...none, remove: ['shape:group'] })).toEqual(refused)
  expect(shapes.has('shape:live')).toBe(true)

  expect(edit_apply(editor as never, { ...none, remove: ['shape:plain'] })).toEqual({ ok: true })
  expect(shapes.has('shape:plain')).toBe(false)
})

test('a script edit refuses a stroke whose packed path cannot be read', async () => {
  const [{ edit_apply }, { script_edit_refused }, { createTLSchema }, ink] = await Promise.all([
    import('../client/board_scripts'),
    import('./board_script'),
    import('@tldraw/tlschema'),
    import('./ink_points'),
  ])
  const good = () => ink.segments_free([{ x: 0, y: 0, z: 0.5 }, { x: 10, y: 10, z: 0.5 }])
  const base = {
    typeName: 'shape', parentId: 'page:p', isLocked: false, x: 0, y: 0, rotation: 0,
    index: 'a1', opacity: 1, meta: {},
  }
  const draw = {
    ...base,
    id: 'shape:draw',
    type: 'draw',
    props: {
      segments: good(), color: 'black', fill: 'none', dash: 'draw', size: 'm',
      isComplete: true, isClosed: false, isPen: false, scale: 1, scaleX: 1, scaleY: 1,
    },
  }
  const highlight = {
    ...base,
    id: 'shape:highlight',
    type: 'highlight',
    props: {
      segments: good(), color: 'black', size: 'm', isComplete: true, isPen: false,
      scale: 1, scaleX: 1, scaleY: 1,
    },
  }
  const shapes = new Map([[draw.id, draw], [highlight.id, highlight]])
  const editor = {
    store: { schema: createTLSchema() },
    getShape: (id: string) => shapes.get(id),
    getAncestorPageId: () => 'page:p',
    getCurrentPageId: () => 'page:p',
    isShapeOrAncestorLocked: (s: { isLocked: boolean }) => s.isLocked,
    getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
    getBindingsInvolvingShape: () => [],
    markHistoryStoppingPoint: () => {},
    run: (fn: () => void) => fn(),
    updateShape: (change: { id: string; props?: Record<string, unknown> }) => {
      const held = shapes.get(change.id)
      if (held) Object.assign(held, change, { props: { ...held.props, ...change.props } })
    },
    deleteShapes: () => {},
    createShape: () => {},
  }
  for (const id of [draw.id, highlight.id]) {
    const before = structuredClone(shapes.get(id))
    const request = script_request_read({
      kind: 'edit',
      call: 1,
      edit: { update: [{ id, props: { segments: [{ type: 'free', path: 'A' }] } }] },
    })
    expect(request?.kind).toBe('edit')
    if (request?.kind !== 'edit') return
    const refused = edit_apply(editor as never, request.edit)
    expect(refused.ok).toBe(false)
    expect(refused.reason).toContain(script_edit_refused.props)
    expect(shapes.get(id)).toEqual(before)
  }
  const updated = edit_apply(editor as never, {
    update: [{ id: draw.id, props: { segments: good() } }],
    remove: [],
    add: [],
  })
  expect(updated).toEqual({ ok: true })
})

test('script words keep hidden marks out of labels edits props and failures', () => {
  const hidden = ['\u061c', '\u200e', '\u200f', '\u202e', '\u2066', '\u{e0041}', '\x07']
  for (const mark of hidden) {
    const text = `safe${mark}text`
    expect(script_request_read({ kind: 'label', id: 'shape:a', text })).toBeNull()
    expect(script_request_read({
      kind: 'edit', call: 1, edit: { update: [{ id: 'shape:a', text }] },
    })).toBeNull()
    expect(script_request_read({
      kind: 'edit', call: 1, edit: { add: [{ type: 'text', x: 0, y: 0, text }] },
    })).toBeNull()
    expect(script_request_read({
      kind: 'edit', call: 1,
      edit: { update: [{ id: 'shape:a', props: { nested: [{ value: text }] } }] },
    })).toBeNull()
    expect(script_request_read({ kind: 'failed', message: text })).toEqual({
      kind: 'failed', message: 'safetext',
    })
    expect(script_request_read({
      kind: 'edit', call: 1,
      edit: { update: [{ id: 'shape:a', props: { [text]: { x: 0, y: 0 } } }] },
    })).toBeNull()
  }

  const plain = 'hello \u{1f469}\u200d\u{1f4bb}\nnext\tline'
  expect(script_request_read({ kind: 'label', id: 'shape:a', text: plain })).toEqual({
    kind: 'label', id: 'shape:a', text: plain,
  })
  expect(script_request_read({
    kind: 'edit', call: 1,
    edit: { update: [{ id: 'shape:a', text: plain, props: { note: plain } }] },
  })).toMatchObject({ kind: 'edit', call: 1 })
  expect(script_request_read({ kind: 'failed', message: plain })).toEqual({
    kind: 'failed', message: plain,
  })
})

test('a live preview error and event text keeps hidden marks off the board', async () => {
  const [{ live_message }, { unplain_pattern }] = await Promise.all([
    import('../client/live_frame_messages'),
    import('./multiplayer'),
  ])
  const bad = 'safe\u202etext\x07'
  const error = live_message({ kind: 'error', key: 'a', message: bad }, 'a')
  expect(error).not.toBeNull()
  if (error?.kind === 'error') expect(unplain_pattern.test(error.message)).toBe(false)
  expect(live_message({ kind: 'event', key: 'a', name: bad, value: 'x' }, 'a')).toBeNull()
  expect(live_message({ kind: 'event', key: 'a', name: 'pick', value: bad }, 'a')).toBeNull()
  expect(live_message({ kind: 'event', key: 'a', name: 'pick', value: 'Monday' }, 'a')).toEqual({
    kind: 'event', name: 'pick', value: 'Monday',
  })
})

test('a tone and path field set to null is refused rather than defaulted', () => {
  expect(script_tone_read({ hz: 440, for: null })).toBeNull()
  expect(script_request_read({ kind: 'tone', tone: { hz: 440, for: null } })).toBeNull()
  expect(script_request_read({ kind: 'tone', tone: { hz: 440 } })).toMatchObject({
    kind: 'tone', tone: { for: 0.25 },
  })
  const line = [{ x: 0, y: 0 }, { x: 1, y: 1 }]
  expect(script_request_read({ kind: 'paths', paths: [{ points: line, color: null }] })).toBeNull()
  expect(script_request_read({ kind: 'paths', paths: [{ points: line, width: null }] })).toBeNull()
})

test('an oversized edit props string is refused before it is stringified whole', () => {
  const encoder = TextEncoder.prototype as unknown as { encode: (input?: string) => Uint8Array }
  const encode = encoder.encode
  let largest = 0
  let read: unknown = undefined
  encoder.encode = function (this: TextEncoder, input?: string) {
    if (typeof input === 'string' && input.length > largest) largest = input.length
    return encode.call(this, input)
  }
  try {
    read = script_request_read({
      kind: 'edit',
      call: 1,
      edit: { update: [{ id: 'shape:a', props: { note: 'x'.repeat(1_000_000) } }] },
    })
  } finally {
    encoder.encode = encode
  }
  expect(read).toBeNull()
  expect(largest).toBeLessThan(100_000)
})

test('boxed String and Number props are measured as their JSON text, not as tables', () => {
  const encoder = TextEncoder.prototype as unknown as { encode: (input?: string) => Uint8Array }
  const encode = encoder.encode
  let largest = 0
  encoder.encode = function (this: TextEncoder, input?: string) {
    if (typeof input === 'string' && input.length > largest) largest = input.length
    return encode.call(this, input)
  }
  let boxed: unknown = undefined
  try {
    boxed = script_request_read({
      kind: 'edit',
      call: 1,
      edit: {
        update: [
          { id: 'shape:a', props: { note: new String('x'.repeat(1_000_000)) } },
        ],
      },
    })
  } finally {
    encoder.encode = encode
  }
  expect(boxed).toBeNull()
  expect(largest).toBeLessThan(100_000)
  const small = script_request_read({
    kind: 'edit',
    call: 1,
    edit: { update: [{ id: 'shape:a', props: { count: new Number(1), on: new Boolean(true) } }] },
  })
  expect(small).not.toBeNull()
  const many = Array.from({ length: 4000 }, () => new Number(10000000000))
  expect(
    script_request_read({
      kind: 'edit',
      call: 2,
      edit: { update: [{ id: 'shape:a', props: { list: many } }] },
    }),
  ).toBeNull()
})

test('a failed request refuses large values without expanding them', () => {
  const message = new Array(100_000)
  const original = Array.prototype.join
  let joins = 0
  Object.defineProperty(Array.prototype, 'join', {
    configurable: true,
    writable: true,
    value: function (this: unknown[], ...args: unknown[]) {
      if (this === message) joins += 1
      return original.apply(this, args as [string?])
    },
  })
  let read: unknown
  try {
    read = script_request_read({ kind: 'failed', message })
  } finally {
    Object.defineProperty(Array.prototype, 'join', {
      configurable: true,
      writable: true,
      value: original,
    })
  }
  expect(joins).toBe(0)
  expect(read).toBeNull()
})

test('script-try ignores hide for a shape that is not on the drawing yet', async () => {
  const { Drawing, script_try } = await import('../cli/script_try')
  const richText = (text: string) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })
  const page = { id: 'page:page', typeName: 'page', name: 'Page 1', index: 'a1', meta: {} }
  const carrier = {
    id: 'shape:carrier', typeName: 'shape', type: 'geo', parentId: 'page:page', index: 'a1',
    x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1,
    props: { geo: 'rectangle', w: 80, h: 40, richText: richText('carrier') }, meta: {},
  }
  const drawing = new Drawing(
    new Map([page, carrier].map((record) => [record.id, record])),
    'page:page',
  )
  const source = `
let added = false
board.on('scene', async (shapes) => {
  const future = shapes.find((shape) => shape.id === 'shape:script-1')
  if (future) return board.label('shape:carrier', future.shown ? 'shown' : 'hidden')
  if (added) return
  added = true
  board.hide('shape:script-1')
  await board.edit({ add: [{ type: 'geo', x: 10, y: 10, w: 20, h: 20 }] })
})`
  const tried = await script_try(drawing, source, [], 0.5)
  expect(tried.calls.filter((call) => call.kind === 'label').at(-1)?.text).toBe('shown')
})

test('script-try refuses adding shapes beyond the page shape limit', async () => {
  const [{ Drawing }, { script_edit_refused }] = await Promise.all([
    import('../cli/script_try'),
    import('./board_script'),
  ])
  const richText = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
  }
  const page = { id: 'page:page', typeName: 'page', name: 'Page 1', index: 'a1', meta: {} }
  const shapes = Array.from({ length: 4000 }, (_, n) => ({
    id: `shape:s${n}`, typeName: 'shape', type: 'geo', parentId: 'page:page', index: 'a1',
    x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1,
    props: { geo: 'rectangle', w: 10, h: 10, richText }, meta: {},
  }))
  const drawing = new Drawing(
    new Map([page, ...shapes].map((record) => [record.id, record])),
    'page:page',
  )
  const add = { type: 'geo' as const, x: 0, y: 0, w: 10, h: 10 }
  expect(drawing.apply({ update: [], remove: [], add: [add] })).toEqual({
    ok: false, reason: script_edit_refused.shapes,
  })
  expect(drawing.apply({ update: [], remove: ['shape:s0'], add: [add] })).toEqual({ ok: true })
})

test('checking an answer leaves its open question waiting on Home', async () => {
  const [
    { BoardEvents }, { SimulatedDisk }, { asks_now },
    { asks_merge, asks_questioned, board_asks }, { questions_open },
  ] = await Promise.all([
      import('../server/board_events'),
      import('../simulation/simulated_disk'),
      import('../client/home_asks'),
      import('./board_asks'),
      import('./open_questions'),
    ])
  const hash = 'f'.repeat(16)
  const board = '0'.repeat(16)
  const wren = { id: 'm-0000000000000001-1', label: 'Wren' }
  const id = '00000000-0000-7000-8000-000000000001'
  const key = '00000000-0001-7000-8000-000000000000'
  const now_ms = Date.UTC(2027, 0, 1, 12)
  const drawing = { root: 'q', elements: { q: { type: 'Ask', props: { ask: 'Shall I push?' } } } }
  const visual = `Ready.\n\n\`\`\`visual\n${JSON.stringify(drawing)}\n\`\`\``
  const events = BoardEvents.open(new SimulatedDisk())
  events.queue(
    'sketch_notify', hash, now_ms, id,
    { request_id: key, text: '@Wren Do it', include_sketch: false },
  )
  events.poll(wren)
  events.ack(id, 'received', undefined, undefined, wren.id)
  events.ack(id, 'updated', visual, { revision: 0, now_ms: now_ms + 10 }, wren.id)
  const waiting = (at_ms: number) => {
    const chat = events.chat()
    const open = questions_open(chat.events, chat.messages, [wren])
    const asks = asks_merge(
      asks_questioned(
        board,
        board_asks(board, chat.events, events.asks_kept(), [wren], at_ms),
        open,
      ),
    )
    return { open, now: asks_now(asks).check }
  }
  expect(waiting(now_ms + 20).now.map((ask) => ask.yes?.text)).toEqual(['Shall I push?'])
  expect(events.check(id, true, now_ms + 30)).toMatchObject({ checked_at_ms: now_ms + 30 })
  const after = waiting(now_ms + 40)
  expect(after.open.map((question) => question.asks[0]!.text)).toEqual(['Shall I push?'])
  expect(after.now.map((ask) => ask.yes?.text)).toEqual(['Shall I push?'])
})

test('a start and a workflow mark must show words', async () => {
  const [{ start_ask_valid, starts_parse }, { workflow_mark_valid }, { visual_read }] =
    await Promise.all([
      import('./starts'),
      import('./whiteboard'),
      import('../client/visual_catalog'),
    ])
  const ask = {
    key: 'e1', from: 'default', board: 'default', title: 'Fix it', task: 'Do the work.',
  }
  const hidden = '\u200b\u200b'
  expect(start_ask_valid(ask)).toBe(true)
  for (const field of ['key', 'title', 'task'] as const) {
    expect(start_ask_valid({ ...ask, [field]: hidden })).toBe(false)
  }
  const shown = (title: string) => JSON.stringify({
    starts: [{ ...ask, title, phase: 'starting', who: null, said: null }],
    boards: {},
  })
  expect(starts_parse(shown('Fix it'))).not.toBeNull()
  expect(starts_parse(shown(hidden))).toBeNull()
  expect(workflow_mark_valid({ id: '0123456789abcdef', name: 'Release check' })).toBe(true)
  expect(workflow_mark_valid({ id: '0123456789abcdef', name: hidden })).toBe(false)
  const spec = (props: Record<string, unknown>) =>
    JSON.stringify({ root: 'a', elements: { a: { type: 'Start', props } } })
  const offer = { board: 'default', title: 'Fix it', task: 'Do the work.' }
  expect(visual_read(spec(offer), { builds: true }).ok).toBe(true)
  for (const field of ['title', 'task', 'agent'] as const) {
    expect(visual_read(spec({ ...offer, [field]: hidden }), { builds: true }).ok).toBe(false)
  }
})
