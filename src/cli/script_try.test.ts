import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { help_commands, help_top } from './help'
import { Drawing, script_try, type Touch } from './script_try'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'script-try-test-')))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

type Json = Record<string, any>

const worded = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
const shape = (id: string, x: number, meta: Json = {}, extra: Json = {}): Json => ({
  id,
  typeName: 'shape',
  type: 'geo',
  parentId: 'page:page',
  index: 'a1',
  x,
  y: 100,
  rotation: 0,
  isLocked: false,
  opacity: 1,
  props: { geo: 'rectangle', w: 80, h: 40, richText: worded(id.slice(6)) },
  meta,
  ...extra,
})
const page = { id: 'page:page', typeName: 'page', name: 'Page 1', index: 'a1', meta: {} }

const knob_drag = `
let knob
board.on('scene', (shapes) => {
  knob = shapes.find((s) => s.meta.name === 'knob')
  board.grab(knob.id)
  board.label(knob.id, 'at ' + knob.x)
})
board.on('drag', async ({ phase, x }) => {
  board.pose({ id: knob.id, x, scale: { x: 2, y: 1 }, opacity: 0.5 })
  if (phase !== 'end') return
  const done = await board.edit({ update: [{ id: knob.id, x }] })
  board.label(knob.id, done.ok ? 'kept' : done.reason)
})
board.on('tap', async ({ id }) => {
  await null
  if (id === knob.id) throw new Error('tapped')
})`

function drawing_of(records: Json[]): Drawing {
  return new Drawing(new Map(records.map((record) => [record.id, record])), 'page:page')
}

test('a script finds a shape by its name, answers a drag, poses, edits and throws', async () => {
  const round = { props: { geo: 'ellipse', w: 40, h: 40 } }
  const knob = shape('shape:new-knob', 100, { name: 'knob' }, round)
  const carrier = shape('shape:new-script', 0, { script: { source: knob_drag } })
  const touches: Touch[] = [
    { at: 0.5, tap: 'shape:new-script' },
    { at: 1, drag: { id: 'shape:new-knob', phase: 'start', x: 100, y: 0 } },
    { at: 1.5, drag: { id: 'shape:new-knob', phase: 'end', x: 160, y: 0 } },
    { at: 2, tap: 'shape:new-knob' },
    { at: 2.5, tap: 'shape:new-knob' },
  ]
  const tried = await script_try(drawing_of([page, knob, carrier]), knob_drag, touches, 3)
  const calls = tried.calls.map(({ ms, kind }) => `${ms} ${kind}`)
  expect(calls).toEqual([
    '0 grab',
    '0 label',
    '1000 pose',
    '1500 pose',
    '1500 edit',
    '1500 label',
    '1560 grab',
    '1560 label',
  ])
  expect(tried.calls[0]).toMatchObject({ kind: 'grab', ids: ['shape:new-knob'] })
  expect(tried.calls[1]).toMatchObject({ text: 'at 100' })
  expect(tried.calls[3]).toMatchObject({ poses: [{ x: 160, scale: { x: 2, y: 1 }, opacity: 0.5 }] })
  expect(tried.calls[4]).toMatchObject({ result: { ok: true } })
  expect(tried.calls[5]).toMatchObject({ text: 'kept' })

  expect(tried.calls[7]).toMatchObject({ text: 'at 160' })
  expect(tried.errors).toEqual([{ ms: 2000, message: 'tapped' }])
  expect(tried.summary.seconds).toBe(2)
  expect(tried.summary).toMatchObject({
    ended: 'failed',
    edits: { kept: 1, refused: 0 },
    calls: { grab: 2, label: 3, pose: 2, edit: 1 },
  })
})

test('seconds of a script run in well under one, as often as it asks', async () => {
  const spin = `
let turn = 0
board.on('scene', (shapes) => {
  const hand = shapes.find((s) => s.meta.name === 'hand')
  setInterval(() => board.pose({ id: hand.id, rotation: (turn += 0.1) }), 1000 / 60)
  setTimeout(() => board.end(), 2500)
})`
  const begun = performance.now()
  const hand = shape('shape:hand', 0, { name: 'hand' })
  const tried = await script_try(drawing_of([page, hand]), spin, [], 5)
  expect(performance.now() - begun).toBeLessThan(1000)
  expect(tried.summary.ended).toBe('end')
  expect(tried.summary.seconds).toBe(2.5)
  expect(tried.summary.poses_per_second).toBeGreaterThan(59)
  expect(tried.summary.poses_per_second).toBeLessThan(61)
  expect(tried.calls.at(-1)).toMatchObject({ ms: 2500, kind: 'end' })
})

test('what a screen refuses is refused here, and says why', async () => {
  const locked = shape('shape:locked', 0, { name: 'locked' }, { isLocked: true })
  const free = shape('shape:free', 200, { name: 'free' })
  const refusing = `
board.on('scene', async (shapes) => {
  const named = (name) => shapes.find((s) => s.meta.name === name)
  board.pose({ id: named('free').id, opacity: 2 })
  board.grab([])
  const done = await board.edit({ update: [{ id: named('locked').id, x: 5 }] })
  console.log('edit', done)
})`
  const touches: Touch[] = [
    { at: 0.1, drag: { id: 'shape:free', phase: 'start', x: 0, y: 0 } },
    { at: 0.2, tap: 'shape:gone' },
  ]
  const tried = await script_try(drawing_of([page, locked, free]), refusing, touches, 1)
  expect(tried.refused.map((entry) => entry.why)).toEqual([
    expect.stringContaining('a pose is {id, x, y, rotation, scale, opacity}'),
    expect.stringContaining('not grabbed'),
    expect.stringContaining('no shape of that id'),
  ])
  expect(tried.calls.find((call) => call.kind === 'edit')).toMatchObject({
    result: { ok: false, reason: 'a shape is missing, locked or a script' },
  })
  expect(tried.logs).toEqual([
    { ms: 0, text: 'edit {"ok":false,"reason":"a shape is missing, locked or a script"}' },
  ])
  expect(tried.summary).toMatchObject({ ended: null, seconds: 1, refused: 3 })
})

test('an edit reaching into a locked group is refused here as on the board', async () => {
  const group = (id: string, parentId: string, isLocked: boolean): Json => ({
    ...shape(id, 0, { name: id.slice(6) }, { type: 'group', parentId, isLocked }),
    props: {},
  })
  const drawing = drawing_of([
    page,
    group('shape:outer', 'page:page', true),
    group('shape:inner', 'shape:outer', false),
    shape('shape:leaf', 0, { name: 'leaf' }, { parentId: 'shape:inner' }),
  ])
  const reaching = `
board.on('scene', async (shapes) => {
  const named = (name) => shapes.find((s) => s.meta.name === name)
  console.log(JSON.stringify(await board.edit({ remove: [named('inner').id] })))
  console.log(JSON.stringify(await board.edit({ update: [{ id: named('leaf').id, x: 5 }] })))
})`
  const tried = await script_try(drawing, reaching, [], 0.2)
  const refused = '{"ok":false,"reason":"a shape is missing, locked or a script"}'
  expect(tried.logs.map((log) => log.text)).toEqual([refused, refused])
  expect(tried.summary.edits).toEqual({ kept: 0, refused: 2 })
  expect([...drawing.records.keys()]).toContain('shape:inner')
  expect(drawing.records.get('shape:leaf')?.x).toBe(0)
})

test('a group holding a locked shape is not moved here, as on the board', async () => {
  const drawing = drawing_of([
    page,
    { ...shape('shape:group', 0, { name: 'group' }, { type: 'group' }), props: {} },
    shape('shape:held', 0, { name: 'held' }, { parentId: 'shape:group', isLocked: true }),
  ])
  const moving = `
board.on('scene', async () => {
  console.log(JSON.stringify(await board.edit({ update: [{ id: 'shape:group', x: 5 }] })))
})`
  const tried = await script_try(drawing, moving, [], 0.2)
  const refused = '{"ok":false,"reason":"a shape is missing, locked or a script"}'
  expect(tried.logs.map((log) => log.text)).toEqual([refused])
  expect(drawing.records.get('shape:group')?.x).toBe(0)
})

test('a target of a locked arrow is not removed here, as on the board', async () => {
  const drawing = drawing_of([
    page,
    shape('shape:target', 0, { name: 'target' }),
    shape('shape:arrow', 0, { name: 'arrow' }, { type: 'arrow', isLocked: true }),
    {
      id: 'binding:b1', typeName: 'binding', type: 'arrow',
      fromId: 'shape:arrow', toId: 'shape:target',
    },
  ])
  const removing = `
board.on('scene', async () => {
  console.log(JSON.stringify(await board.edit({ remove: ['shape:target'] })))
})`
  const tried = await script_try(drawing, removing, [], 0.2)
  const refused = '{"ok":false,"reason":"a shape is missing, locked or a script"}'
  expect(tried.logs.map((log) => log.text)).toEqual([refused])
  expect(drawing.records.has('shape:target')).toBe(true)
})

test.each([true, false])('66 groups down, arrow locked: %s, as on the board', async (isLocked) => {
  const groups = Array.from({ length: 66 }, (_, n) => ({
    ...shape(`shape:g${n}`, 0, {}, { type: 'group', parentId: n ? `shape:g${n - 1}` : page.id }),
    props: {},
  }))
  const drawing = drawing_of([
    page,
    ...groups,
    shape('shape:target', 0, {}, { parentId: 'shape:g65' }),
    shape('shape:arrow', 0, {}, { type: 'arrow', isLocked }),
    {
      id: 'binding:b1', typeName: 'binding', type: 'arrow',
      fromId: 'shape:arrow', toId: 'shape:target',
    },
  ])
  const removing = `
board.on('scene', async () => {
  console.log((await board.edit({ remove: ['shape:g0'] })).ok)
})`
  const tried = await script_try(drawing, removing, [], 0.2)
  expect(tried.logs[0]?.text).toBe(String(!isLocked))
  expect(drawing.records.has('shape:target')).toBe(isLocked)
})

test('a shape on another page is not changed here, as on the board', async () => {
  const drawing = drawing_of([
    page,
    { ...page, id: 'page:other', name: 'Page 2', index: 'a2' },
    shape('shape:away', 0, { name: 'away' }, { parentId: 'page:other' }),
  ])
  const reaching = `
board.on('scene', async () => {
  console.log(JSON.stringify(await board.edit({ update: [{ id: 'shape:away', x: 5 }] })))
  console.log(JSON.stringify(await board.edit({ remove: ['shape:away'] })))
})`
  const tried = await script_try(drawing, reaching, [], 0.2)
  const refused = '{"ok":false,"reason":"a shape is missing, locked or a script"}'
  expect(tried.logs.map((log) => log.text)).toEqual([refused, refused])
  expect(drawing.records.get('shape:away')?.x).toBe(0)
})

test('a script at its limit of labels changes those it holds, and adds none', async () => {
  const labelling = `
board.on('scene', () => {
  for (let n = 0; n < 64; n += 1) board.label('shape:s' + n, 'one')
  board.label('shape:s0', 'two')
  board.label('shape:s64', 'one')
})`
  const tried = await script_try(drawing_of([page]), labelling, [], 0.2)
  expect(tried.refused.map((entry) => entry.sent)).toEqual([
    expect.objectContaining({ kind: 'label', id: 'shape:s64' }),
  ])
  expect(tried.refused[0]?.why).toBe('at most 64 labels at once')
})

const whole = (id: string, type: string, props: Json): Json => ({
  ...shape(id, 0, { name: id.slice(6) }),
  type,
  props,
})
const geo_props = {
  geo: 'rectangle', w: 80, h: 40, growY: 0, dash: 'solid', fill: 'none', color: 'black',
  labelColor: 'black', size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle',
  richText: worded('box'), url: '', scale: 1, flipX: false, flipY: false,
}
const line_props = {
  color: 'black', dash: 'solid', size: 'm', spline: 'line', scale: 1,
  points: { a1: { id: 'a1', index: 'a1', x: 0, y: 0 }, a2: { id: 'a2', index: 'a2', x: 50, y: 0 } },
}

test('a script edit sets props, tldraw checks them, and one it refuses makes nothing', async () => {
  const box = whole('shape:box', 'geo', geo_props)
  const records = [page, box, whole('shape:arm', 'line', line_props)]
  const colouring = `
let once = false
board.on('scene', async (shapes) => {
  const named = (name) => shapes.find((s) => s.meta.name === name)
  if (once) return
  once = true
  const points = [{ x: 0, y: 0 }, { x: 120, y: 30 }]
  const kept = await board.edit({ update: [
    { id: named('box').id, props: { color: 'red', w: 200 } },
    { id: named('arm').id, props: { points } },
  ] })
  const refused = await board.edit({ update: [{ id: named('box').id, props: { color: 'plaid' } }] })
  console.log(JSON.stringify([kept, refused.ok, refused.reason.slice(0, 20)]))
  board.edit({ update: [{ id: named('box').id, props: { text: 'words go as text' } }] })
})`
  const drawing = drawing_of(records)
  const tried = await script_try(drawing, colouring, [], 0.5)
  const [kept, refused_ok, reason] = JSON.parse(String(tried.logs[0]!.text))
  expect(kept).toEqual({ ok: true })
  expect([refused_ok, reason]).toEqual([false, 'props tldraw refuses'])
  expect(tried.refused.map((entry) => entry.why)).toEqual([expect.stringContaining('an edit is')])
  expect(drawing.records.get('shape:box')!.props).toMatchObject({ color: 'red', w: 200 })
  expect(Object.values(drawing.records.get('shape:arm')!.props.points)).toEqual([
    { id: 'a0', index: 'a0', x: 0, y: 0 },
    { id: 'a1', index: 'a1', x: 120, y: 30 },
  ])
})

test('the scene tells each shape its meta, without its script and within bounds', async () => {
  const big = { name: 'big', notes: 'x'.repeat(4000), after: 'kept' }
  const told = `board.on('scene', (shapes) => {
  for (const s of shapes) board.label(s.id, JSON.stringify([s.text, s.w, s.h, s.meta]))
})`
  const own = shape('shape:own', 0, { script: { source: told } })
  const records = [page, shape('shape:big', 0, big), own]
  const tried = await script_try(drawing_of(records), told, [], 0.1)
  const labels = tried.calls.map((call) => JSON.parse(String(call.text)))
  expect(labels).toEqual([
    ['big', 80, 40, { name: 'big', after: 'kept' }],
    ['own', 80, 40, {}],
  ])
})

const cli = async (...args: string[]) => {
  const entry = path.join(import.meta.dir, 'main.ts')
  const child = Bun.spawn([process.execPath, entry, 'script-try', ...args, '--json'], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const stdout = await new Response(child.stdout).text()
  return { code: await child.exited, json: JSON.parse(stdout) as Json }
}
const file = (name: string, value: unknown) => {
  const written = path.join(root, name)
  fs.writeFileSync(written, JSON.stringify(value))
  return written
}

test('the command tries the script in an edit file, and never one only in the scene', async () => {
  const carried = shape('shape:old', 0, { script: { source: "board.label('shape:old', 'ran')" } })
  const scene = file('scene.json', { session: 'x', base_sequence: 1, records: [page, carried] })
  const source = "board.on('scene', () => { throw new Error('boom') })"
  const adds = [
    shape('shape:new-script', 0, { script: { source } }),
    shape('shape:new-dial', 50, { name: 'dial' }, { props: { geo: 'ellipse', text: 'Dial' } }),
  ]
  const edit = file('edit.json', { base_sequence: 1, adds, updates: [], deletes: [] })

  const threw = await cli('--scene', scene, '--edit', edit, '--shape', 'shape:new-script')
  expect(threw.code).toBe(1)
  expect(threw.json).toMatchObject({
    status: 'failure',
    code: 'script_threw',
    message: 'The program threw: boom.',
    errors: [{ ms: 0, message: 'boom' }],
    summary: { ended: 'failed' },
  })

  const refused = await cli('--scene', scene, '--edit', edit, '--shape', 'shape:old')
  expect(refused.code).toBe(1)
  expect(refused.json).toMatchObject({ code: 'usage_error' })
  expect(refused.json.message).toContain('is not run here')
  expect(refused.json.calls).toBeUndefined()

  const own = path.join(root, 'own.js')
  fs.writeFileSync(own, "board.on('scene', (s) => board.label('shape:old', s.length + ' shapes'))")
  const ran = await cli('--scene', scene, '--edit', edit, '--shape', 'shape:old', '--source', own)
  expect(ran.code).toBe(0)
  expect(ran.json).toMatchObject({ code: 'script_tried', calls: [{ text: '3 shapes' }] })
}, 15_000)

test('the edit file is read as whiteboard-edit reads it: short and partial records', async () => {
  const kept = shape('shape:kept', 0, { name: 'kept' })
  const scene = file('short-scene.json', { session: 'x', base_sequence: 1, records: [page, kept] })
  const source = `board.on('scene', (shapes) => {
    const kept = shapes.find((s) => s.meta.name === 'kept')
    const dial = shapes.find((s) => s.meta.name === 'dial')
    board.label(kept.id, kept.x + ' ' + kept.w + ' ' + dial.type + ' ' + dial.parent)
  })`
  const adds = [
    { id: 'shape:new-script', type: 'geo', meta: { script: { source } } },
    { id: 'shape:new-dial', type: 'geo', x: 50, meta: { name: 'dial' }, props: { text: 'Dial' } },
  ]
  const updates = [{ record: { id: 'shape:kept', type: 'geo', x: 30 }, base_hash: 'a'.repeat(64) }]
  const edit = file('short-edit.json', { base_sequence: 1, adds, updates, deletes: [] })

  const ran = await cli('--scene', scene, '--edit', edit, '--shape', 'shape:new-script')
  expect(ran.code).toBe(0)
  expect(ran.json).toMatchObject({ code: 'script_tried', calls: [{ text: '30 80 geo page:page' }] })

  const unhashed = { adds: [], updates: [{ record: { id: 'shape:kept' } }], deletes: [] }
  const no_hash = file('no-hash.json', unhashed)
  const refused = await cli('--scene', scene, '--edit', no_hash, '--shape', 'shape:kept')
  expect(refused.json.message).toContain('update 1 (shape:kept) needs a record and a base_hash')

  for (const bad of [{ adds: {}, updates: [] }, { adds: [], updates: {} }, ['not-an-object']]) {
    const bad_edit = file('bad-edit.json', bad)
    const rejected = await cli('--scene', scene, '--edit', bad_edit, '--shape', 'shape:kept')
    expect(rejected.code).toBe(1)
    expect(rejected.json).toMatchObject({ status: 'failure', code: 'usage_error' })
    expect(rejected.json.message).toContain('whiteboard-edit would refuse the edit file')
  }
}, 15_000)

test('agents are told how to name shapes, try a script, and pose with scale and opacity', () => {
  const edit = help_commands['whiteboard-edit']
  expect(help_top).toContain('script-try')
  expect(help_commands['script-try']).toContain('never run here')
  expect(help_commands['script-try']).toContain('--tap')
  expect(edit).toContain("s.meta.name === 'knob'")
  expect(edit).toContain('board.pose([{id, x, y, rotation, scale, opacity}])')
  expect(edit).toContain('with script-try')
  expect(edit).toContain('dashed one piece at a time')
})

test('living sketches run in script-try with --tap coords, styled paths and opacity', async () => {
  const scene_sketch = shape('shape:scene-cap', 0, {
    sketch: {
      action: 'Play', source: 'board.label("shape:other", "ran")',
      roles: { Box: ['shape:other'] }, controls: ['Box'], writable: [],
    },
  })
  const scene = file('sketch-scene.json', {
    session: 'x', base_sequence: 1, records: [page, shape('shape:other', 10), scene_sketch],
  })

  const nope = await cli('--scene', scene, '--shape', 'shape:scene-cap')
  expect(nope.code).toBe(1)
  expect(nope.json.message).toContain('is not run here')

  const source = `
    board.on('scene', (shapes) => board.hide([shapes[0].id]))
    board.on('tap', ({ id, role, x, y }) => {
      board.label(id, role + ' ' + Math.round(x) + ',' + Math.round(y))
      board.paths([{ points: [{ x, y }, { x: x + 20, y }], color: 'amber', width: 'thick' }])
      board.pose({ id, opacity: 0 })
    })
  `
  const cap = {
    id: 'shape:new-cap', type: 'text', x: 100, y: 40, props: { text: 'Pad' },
    meta: {
      sketch: { action: 'Play', source, roles: { Pad: ['shape:new-pad'] }, controls: ['Pad'] },
    },
  }
  const pad = { id: 'shape:new-pad', type: 'geo', x: 100, y: 100, props: { w: 200, h: 120 } }
  const edit = file('sketch-edit.json', {
    base_sequence: 1, adds: [pad, cap], updates: [], deletes: [],
  })
  const touches = file('sketch-touches.json', [{ at: 0.4, tap: 'Pad' }])
  const ran = await cli(
    '--scene', scene, '--edit', edit, '--shape', 'shape:new-cap',
    '--tap', 'Pad@140,150', '--touches', touches, '--seconds', '1',
  )
  expect(ran.code).toBe(0)
  expect(ran.json).toMatchObject({ code: 'script_tried' })
  expect(ran.json.calls).toContainEqual(
    expect.objectContaining({ kind: 'label', id: 'shape:new-pad', text: 'Pad 140,150' }),
  )
  expect(ran.json.calls).toContainEqual(
    expect.objectContaining({
      kind: 'paths',
      paths: [{ points: [{ x: 140, y: 150 }, { x: 160, y: 150 }], color: 'amber', width: 'thick' }],
    }),
  )
  expect(ran.json.refused.map((r: Json) => r.why)).toEqual([
    'not available in living sketches',
    'shape handle is disabled at opacity 0',
  ])
}, 15_000)

test('script-try defaults omitted lists and passes visual bounds for draw strokes', async () => {
  const stroke = {
    id: 'shape:stroke', typeName: 'shape', type: 'draw', parentId: 'page:page', x: 300, y: 200,
    rotation: 0,
    props: {
      scale: 0.72, scaleX: 1, scaleY: 1,
      segments: [{ type: 'free', points: [{ x: -40, y: -20, z: 0.5 }, { x: 60, y: 80, z: 0.5 }] }],
    },
  }
  const scene = file('draw-scene.json', { records: [page, stroke] })
  const cap = {
    id: 'shape:new-cap', type: 'text', x: 300, y: 120, props: { text: 'Draw' },
    meta: {
      sketch: {
        action: 'Play', roles: { Stroke: ['shape:stroke'] }, controls: ['Stroke'], writable: [],
        source: `
          board.on('scene', (shapes) => {
            const b = shapes[0].bounds
            board.label(shapes[0].id, [b.x, b.y, b.w, b.h, b.cx, b.cy].join(','))
          })
        `,
      },
    },
  }
  const edit = file('draw-edit.json', { base_sequence: 1, adds: [cap] })
  const ran = await cli(
    '--scene', scene, '--edit', edit, '--shape', 'shape:new-cap', '--seconds', '1',
  )
  expect(ran.code).toBe(0)
  expect(ran.json.calls).toContainEqual(
    expect.objectContaining({ kind: 'label', id: 'shape:stroke', text: '260,180,100,100,310,230' }),
  )
}, 15_000)

test('a gathering sketch sees marks drawn inside its area, as a screen gathers them', async () => {
  const area = shape('shape:area', 0, {}, { y: 0, props: { geo: 'rectangle', w: 400, h: 300 } })
  const mark = (id: string, x: number, extra: Json = {}) => ({
    id, typeName: 'shape', type: 'draw', parentId: 'page:page', index: 'a2', x, y: 150,
    rotation: 0, isLocked: false, opacity: 1, meta: {},
    props: {
      scale: 1, scaleX: 1, scaleY: 1, isComplete: true,
      segments: [{ type: 'free', points: [{ x: 0, y: 0, z: 0.5 }, { x: 10, y: 0, z: 0.5 }] }],
    },
    ...extra,
  })
  const scene = file('gather-scene.json', {
    records: [
      page, area, mark('shape:inside', 100), mark('shape:outside', 900),
      mark('shape:unfinished', 120, { props: { ...mark('x', 0).props, isComplete: false } }),
      mark('shape:held', 140, { isLocked: true }),
    ],
  })
  const cap = {
    id: 'shape:new-cap', type: 'text', x: 0, y: -80, props: { text: 'Pegs' },
    meta: {
      sketch: {
        action: 'Play', roles: { Frame: ['shape:area'] }, gather: { Pegs: 'Frame' },
        controls: ['Pegs'],
        source: `
          board.on('scene', (shapes) => {
            for (const s of shapes) if (s.role === 'Pegs') board.label(s.id, 'peg')
          })
          board.on('tap', ({ id, role }) => board.pose([{ id, opacity: 0.5 }]))
        `,
      },
    },
  }
  const drawn = { ...mark('shape:new-drawn', 200), typeName: undefined, index: undefined }
  const edit = file('gather-edit.json', { base_sequence: 1, adds: [cap, drawn] })
  const touches = file('gather-touches.json', [{ at: 0.2, tap: 'shape:new-drawn' }])
  const ran = await cli(
    '--scene', scene, '--edit', edit, '--shape', 'shape:new-cap', '--touches', touches,
    '--seconds', '1',
  )
  expect(ran.code).toBe(0)
  const labelled = ran.json.calls.filter((c: Json) => c.kind === 'label').map((c: Json) => c.id)
  expect(labelled.sort()).toEqual(['shape:inside', 'shape:new-drawn'])
  expect(ran.json.calls).toContainEqual(expect.objectContaining({ kind: 'pose' }))
  expect(ran.json.refused ?? []).toEqual([])
}, 15_000)

test('a promise microtask loop or chain is stopped at the entry deadline', async () => {
  const runner = shape('shape:runner', 0)
  const microtask_loop = 'Promise.resolve().then(() => { for (;;) {} })'
  const microtask_chain = 'function f() { Promise.resolve().then(f) }; f()'

  const direct = await script_try(drawing_of([page, runner]), microtask_chain, [], 0.1)
  expect(direct.summary.ended).toBe('failed')
  expect(direct.errors).toHaveLength(1)

  const scene = file('microtask-scene.json', { records: [page, runner] })
  const source = path.join(root, 'microtask.js')
  fs.writeFileSync(source, microtask_loop)
  const ran = await cli(
    '--scene', scene, '--shape', 'shape:runner', '--source', source, '--seconds', '0.1',
  )
  expect(ran.code).toBe(1)
  expect(ran.json).toMatchObject({ status: 'failure', code: 'script_threw' })
}, 15_000)

test('large non-ASCII results cross child output chunks without corruption', async () => {
  const target = shape('shape:utf8', 0)
  const label = '\u20ac'.repeat(200)
  const source = `board.on('scene', () => {
    for (let i = 0; i < 1000; i += 1) board.label('shape:utf8', '${label}')
  })`
  const tried = await script_try(drawing_of([page, target]), source, [], 0.1)
  expect(tried.calls).toHaveLength(1000)
  expect(tried.calls.every((call) => call.text === label)).toBe(true)
}, 20_000)

test('cancelled timers leave the heap without spending turns or scrambling order', async () => {
  const runner = shape('shape:runner', 0)
  const source = `
    const ordered = [10, 100, 20, 200, 300, 25, 30]
    const handles = ordered.map((ms) =>
      setTimeout(() => board.label('shape:runner', 't:' + ms), ms),
    )
    clearTimeout(handles[3])
    setTimeout(() => board.label('shape:runner', 't:500'), 500)
    clearTimeout(handles[6])
    clearTimeout(handles[6])
    clearTimeout(999999)
    let ticks = 0
    const repeat = setInterval(() => {
      ticks += 1
      board.label('shape:runner', 'i:' + ticks)
      clearInterval(repeat)
    }, 15)
    for (let i = 0; i <= 200000; i += 1) {
      const id = setTimeout(() => board.label('shape:runner', 'never'), i % 5)
      clearTimeout(id)
    }
    setTimeout(() => board.label('shape:runner', 'still runs'), 0)
  `
  const tried = await script_try(drawing_of([page, runner]), source, [], 1)
  expect(tried.summary.ended).toBeNull()
  expect(tried.errors).toEqual([])
  expect(tried.calls.map((call) => call.text)).toEqual([
    'still runs',
    't:10',
    'i:1',
    't:20',
    't:25',
    't:100',
    't:300',
    't:500',
  ])
}, 20_000)


test('a shape a script adds can have its props or text changed afterwards', () => {
  const drawing = drawing_of([page, shape('shape:box', 0)])
  const add = {
    update: [],
    remove: [],
    add: [
      { type: 'geo' as const, x: 10, y: 20, w: 50, h: 60 },
      { type: 'text' as const, x: 30, y: 40, text: 'hi' },
      { type: 'note' as const, x: 50, y: 60 },
    ],
  }
  expect(drawing.apply(add)).toEqual({ ok: true })
  const added = [...drawing.records.values()].filter((r) => r.id.startsWith('shape:script-'))
  expect(added.map((record) => record.type)).toEqual(['geo', 'text', 'note'])
  for (const record of added) {
    expect(drawing.apply({ update: [{ id: record.id, x: 5 }], remove: [], add: [] }))
      .toEqual({ ok: true })
    expect(drawing.apply({ update: [{ id: record.id, props: { scale: 2 } }], remove: [], add: [] }))
      .toEqual({ ok: true })
  }
  const geo = added.find((record) => record.type === 'geo')!
  expect(drawing.apply({
    update: [{ id: geo.id, props: { color: 'red', dash: 'dashed' } }], remove: [], add: [],
  })).toEqual({ ok: true })
  expect(drawing.records.get(geo.id)!.props).toMatchObject({ color: 'red', dash: 'dashed' })
  const words = added.find((record) => record.type === 'text')!
  expect(drawing.apply({ update: [{ id: words.id, text: 'changed' }], remove: [], add: [] }))
    .toEqual({ ok: true })
  expect(drawing.records.get(words.id)!.props.richText).toEqual({
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'changed' }] }],
  })
})


test('a living sketch scene carries role outlines in page coordinates', () => {
  const outlined = shape('shape:outlined', 100)
  outlined.rotation = Math.PI / 2
  const drawing = drawing_of([page, outlined])
  const source = 'board.on("scene", () => {})'
  const scene = drawing.sketch_scene({
    source,
    action: 'Play',
    roles: new Map([[outlined.id, 'Pad']]),
    controls: new Set(['Pad']),
    starts: new Set(),
    writable: new Set(),
    gather: new Map(),
  })[0]!
  expect(scene.paths).toHaveLength(1)
  expect(scene.paths[0]).toMatchObject({ closed: true, width: 6.25 })
  expect(scene.paths[0].points.slice(0, 2)).toEqual([
    { x: 100, y: 100 },
    { x: 100, y: 180 },
  ])
})

test('a living sketch keeps a role whose outline cannot be read', async () => {
  const invalid = shape('shape:invalid', 0)
  invalid.props.geo = 'banana'
  const source = `board.on('scene', (s) => board.label(s[0].id, s[0].paths.length))`
  const sketch = {
    source, action: 'Play', roles: new Map<string, string>([[invalid.id, 'Pad']]),
    controls: new Set(['Pad']), starts: new Set<string>(), writable: new Set<string>(),
    gather: new Map<string, string>(),
  }
  const tried = await script_try(drawing_of([page, invalid]), source, [], 0.2, sketch)
  expect(tried.errors).toEqual([])
  expect(tried.calls).toContainEqual(
    expect.objectContaining({ kind: 'label', id: invalid.id, text: '0' }),
  )
})

test('only gathered marks are omitted past the outline point budget', async () => {
  const points = Object.fromEntries(Array.from({ length: 9000 }, (_, n) => {
    const index = String(n).padStart(5, '0')
    return [index, { id: index, index, x: n, y: 0 }]
  }))
  const mark = {
    ...shape('shape:mark', 0),
    id: 'shape:mark',
    type: 'line',
    props: { ...line_props, points },
  }
  const source = `board.on('scene', (s) =>
    board.label('shape:area', s.map((one) => one.id).join(',')))`
  const sketch = {
    source, action: 'Play', roles: new Map<string, string>([[mark.id, 'Line']]),
    controls: new Set<string>(), starts: new Set<string>(), writable: new Set<string>(),
    gather: new Map<string, string>(),
  }
  const tried = await script_try(drawing_of([page, mark]), source, [], 0.2, sketch)
  expect(tried.errors).toEqual([{ ms: 0, message: 'Choose a smaller drawing.' }])
  const area = shape('shape:area', 0)
  area.props.w = 10000
  const gathering = drawing_of([page, area, mark])
  const gathered = gathering.sketch_gathered({
    ...sketch, roles: new Map([[area.id, 'Frame']]), gather: new Map([['Line', 'Frame']]),
  }, 'shape:owner')
  expect(gathered.roles.size).toBe(2)
  const included = await script_try(gathering, source, [], 0.2, gathered)
  expect(included.errors).toEqual([])
  expect(included.calls).toContainEqual(
    expect.objectContaining({ kind: 'label', id: area.id, text: area.id }),
  )
})

test('a living sketch role reports its own size when rotated', async () => {
  const pad = shape('shape:pad', 100, { name: 'pad' }, {
    rotation: Math.PI / 2,
    props: { geo: 'rectangle', w: 200, h: 120, growY: 30, scale: 0.5 },
  })
  const source = `board.on('scene', (shapes) => board.label(shapes[0].id, ` +
    `shapes[0].w + 'x' + shapes[0].h + ' ' + Math.round(shapes[0].bounds.w) + 'x' + ` +
    `Math.round(shapes[0].bounds.h)))`
  const sketch = {
    source, action: 'Play', roles: new Map([[pad.id, 'Pad']]),
    controls: new Set(['Pad']), starts: new Set<string>(), writable: new Set<string>(),
    gather: new Map<string, string>(),
  }
  const tried = await script_try(drawing_of([page, pad]), source, [], 0.2, sketch)
  expect(tried.errors).toEqual([])
  expect(tried.calls).toContainEqual(
    expect.objectContaining({ kind: 'label', id: pad.id, text: '200x150 150x200' }),
  )
})

test('a scene sketch run with --source gets the living-sketch harness', async () => {
  const pad = shape('shape:scene-pad', 10)
  const cap = shape('shape:scene-cap', 0, {
    sketch: {
      action: 'Play',
      source: 'board.on("scene", () => {})',
      roles: { Pad: ['shape:scene-pad'] },
      controls: ['Pad'],
      writable: [],
    },
  })
  const scene = file('run-scene.json', {
    session: 'x', base_sequence: 1, records: [page, pad, cap],
  })
  const own = path.join(root, 'run-source.js')
  fs.writeFileSync(own,
    `board.on('scene', () => board.paths([{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], ` +
    `color: 'amber', width: 'thick' }]))`)
  const ran = await cli(
    '--scene', scene, '--shape', 'shape:scene-cap', '--source', own, '--seconds', '0.2',
  )
  expect(ran.code).toBe(0)
  expect(ran.json.errors).toEqual([])
  expect(ran.json.calls).toContainEqual(
    expect.objectContaining({
      kind: 'paths',
      paths: [expect.objectContaining({ color: 'amber' })],
    }),
  )
}, 15_000)

test('script-try gathers a guest mark the board gathers', () => {
  const area = shape('shape:area', 0, {}, { y: 0, props: { geo: 'rectangle', w: 400, h: 300 } })
  const stamp = { guest: { id: '0123456789abcdef', name: 'Sam' } }
  const guest = shape('shape:guest', 150, {}, { meta: stamp })
  const plain = shape('shape:plain', 100)
  const locked = shape('shape:locked', 140, {}, { isLocked: true })
  const drawing = drawing_of([page, area, guest, plain, locked])
  const sketch = {
    source: 'board.end()', action: 'Play', roles: new Map([['shape:area', 'Frame']]),
    controls: new Set(['Pegs']), starts: new Set(), writable: new Set(),
    gather: new Map([['Pegs', 'Frame']]),
  }
  const gathered = drawing.sketch_gathered(sketch as never, 'shape:owner')
  expect([...gathered.roles.keys()].sort()).toEqual(['shape:area', 'shape:guest', 'shape:plain'])
})
