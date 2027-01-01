import { expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { segments_free } from '../shared/ink_points'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import type { SceneRecord } from './board_context'
import { agent_log_kept_ms, render_kept_ms, scene_kept_ms } from './native_commands'
import {
  bundle_chars_max,
  selection_bundle_format,
  shape_summary_line,
  take_bundle_fetch,
  take_bundle_format,
} from './request_bundle'

const rich = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})

const draw_stroke = (id: string, x: number, y: number, packed: boolean): SceneRecord => ({
  id,
  typeName: 'shape',
  type: 'draw',
  parentId: 'page:a',
  x,
  y,
  props: {
    color: 'black',
    scale: 0.72,
    scaleX: 1,
    scaleY: 1,
    segments: packed
      ? segments_free([
          { x: -30, y: -10, z: 0.35 },
          { x: 70, y: 90, z: 0.35 },
        ])
      : [
          {
            type: 'free',
            points: [
              { x: -30, y: -10, z: 0.35 },
              { x: 70, y: 90, z: 0.35 },
            ],
          },
        ],
  },
})

const tiny_png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJ' +
    'ggg==',
  'base64',
)

function mock_board_server(take_id: string, stroke: SceneRecord, is_open: () => boolean) {
  return http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === `${whiteboard_path}take/read`) {
      res.end(
        JSON.stringify({
          id: take_id,
          page: 'page:a',
          seconds: 3.5,
          phrases: [{ n: 0, start_ms: 0, end_ms: 3500, text: 'Launch bird', ids: ['shape:bird'] }],
          shapes: [stroke],
        }),
      )
      return
    }
    if (url.pathname === `${whiteboard_path}native/scene`) {
      const body = { base_sequence: 19, records: [stroke], hashes: { 'shape:bird': 'h9' } }
      res.end(JSON.stringify(body))
      return
    }
    if (url.pathname === `${whiteboard_path}render`) {
      if (!is_open()) {
        res.statusCode = 503
        res.end(JSON.stringify({ code: 'stage_closed' }))
        return
      }
      res.end(
        JSON.stringify({
          session: '0123456789abcdef',
          bounds: { x: 270, y: 390, w: 100, h: 100 },
          scale: 1,
          width: 1,
          height: 1,
          png: tiny_png.toString('base64'),
          shapes: [{ id: 'shape:bird', x: 271, y: 391, w: 98, h: 98 }],
        }),
      )
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
}

test('shape_summary_line handles visual bounds, origin offset, style and packed draw', () => {
  const plain = draw_stroke('shape:p', 200, 300, false)
  const packed = draw_stroke('shape:k', 200, 300, true)
  const by_id = new Map([plain, packed].map((s) => [s.id, s]))

  const a = shape_summary_line(plain, by_id, 'h1')
  const b = shape_summary_line(packed, by_id, 'h2')
  expect(a).toBe(
    '- shape:p draw box=170,290 100x100 c=220,340 at=200,300 black scale=0.72 z=0.35 #h1',
  )
  expect(b).toBe(
    '- shape:k draw box=170,290 100x100 c=220,340 at=200,300 black scale=0.72 z=0.35 #h2',
  )
})

test('selection_bundle_format summarizes only selected_shapes synchronously', () => {
  const card: SceneRecord = {
    id: 'shape:c',
    typeName: 'shape',
    type: 'geo',
    parentId: 'page:a',
    x: 40,
    y: 80,
    props: { w: 120, h: 60, geo: 'rectangle', color: 'green', richText: rich('Cannon') },
  }
  const text = selection_bundle_format([card, draw_stroke('shape:d', 200, 300, true)])
  expect(text).not.toBeNull()
  expect(text).toContain('no board read performed')
  expect(text).toContain('- shape:c geo box=40,80 120x60 c=100,110 rectangle green "Cannon"')
  expect(text).toContain('- shape:d draw box=170,290 100x100 c=220,340 at=200,300')
  expect(selection_bundle_format([])).toBeNull()
})

test('take_bundle_format lists phrases, base_sequence, shapes, hashes and stays bounded', () => {
  const stroke = draw_stroke('shape:b1', 100, 200, false)
  const bundle = take_bundle_format({
    takes: [
      {
        id: '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55',
        page: 'page:a',
        seconds: 4.2,
        phrases: [{ start_ms: 0, end_ms: 4200, text: 'Make this bird fly', ids: ['shape:b1'] }],
        shapes: [stroke],
      },
    ],
    base_sequence: 42,
    hashes: { 'shape:b1': 'abc123' },
    png_path: '/tmp/bundle.png',
  })
  expect(bundle).toContain('base_sequence: 42')
  expect(bundle).toContain('rendered_png: /tmp/bundle.png')
  expect(bundle).toContain('[0.0-4.2s] "Make this bird fly" -> shape:b1')
  expect(bundle).toContain('- shape:b1 draw box=70,190 100x100 c=120,240 at=100,200')
  expect(bundle).toContain('#abc123')

  const huge = Array.from({ length: 120 }, (_, i) => ({
    start_ms: i * 1000,
    end_ms: (i + 1) * 1000,
    text: 'x'.repeat(260),
    ids: ['shape:b1'],
  }))
  const cut = take_bundle_format({
    takes: [{ id: '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55', phrases: huge }],
  })
  expect(cut!.length).toBeLessThanOrEqual(bundle_chars_max)

  const many = huge.slice(0, 65).map((phrase) => ({ ...phrase, text: 'go' }))
  const listed = take_bundle_format({
    takes: [{ id: '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55', phrases: many }],
  })
  expect(listed).toContain('… and 1 more (use whiteboard-take for full phrases)')

  const long_phrase =
    'Please update the checklist and confirm every step before changing the release notes, ' +
    'rehearsing the rollback, verifying both logs, checking every checksum, and letting the ' +
    'owner know which files changed, why each one was edited, and when the build finished ' +
    'cleanly with all checks green.'
  expect(long_phrase.length).toBeGreaterThan(280)
  const kept = take_bundle_format({
    takes: [{
      id: '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55',
      phrases: [{ start_ms: 0, end_ms: 12_000, text: long_phrase }],
    }],
  })
  expect(kept).toContain(`"${long_phrase}"`)
})

test('take_bundle_fetch hydrates take, hashes and PNG when open, skips when closed', async () => {
  const take_id = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
  const stroke = draw_stroke('shape:bird', 300, 400, false)
  let stage_open = true
  const server = mock_board_server(take_id, stroke, () => stage_open)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const binding: Binding = {
    session: '0123456789abcdef',
    owner: 'm-1',
    token: 'tok-1',
  }
  const request = {
    id: 'ev-1',
    state: 'received',
    text: `@Fern Talked while sketching: take ${take_id}`,
  }

  try {
    const open = await take_bundle_fetch(request, port, binding)
    expect(open).toContain('base_sequence: 19')
    expect(open).toContain('Launch bird')
    expect(open).toContain('box=271,391 98x98 c=320,440')
    expect(open).toContain('#h9')
    const png_match = /rendered_png: (\S+)/.exec(open!)
    expect(png_match).not.toBeNull()
    expect(fs.existsSync(png_match![1]!)).toBe(true)
    fs.rmSync(png_match![1]!, { force: true })

    stage_open = false
    const closed = await take_bundle_fetch(request, port, binding)
    expect(closed).toContain('base_sequence: 19')
    expect(closed).toContain('box=270,390 100x100 c=320,440')
    expect(closed).not.toContain('rendered_png:')
  } finally {
    server.close()
  }
})

test('take_bundle_fetch never writes through a link in board outputs', async () => {
  const take_id = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
  const stroke = draw_stroke('shape:bird', 300, 400, false)
  const server = mock_board_server(take_id, stroke, () => true)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const binding: Binding = { session: '0123456789abcdef', owner: 'm-1', token: 'tok-1' }
  const request = {
    id: 'ev-1',
    state: 'received',
    text: `@Fern Talked while sketching: take ${take_id}`,
  }
  const board = path.join(os.tmpdir(), 'tldraw-sync', 'sessions', binding.session)
  const native = path.join(board, 'native')
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-link-'))
  const owned = path.join(outside, 'owned')
  const clock = spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)

  try {
    fs.rmSync(board, { recursive: true, force: true })
    fs.mkdirSync(native, { recursive: true })
    fs.writeFileSync(owned, 'private')
    const partial = path.join(
      native,
      `bundle-1700000000000-${process.pid}.png.${process.pid}.partial`,
    )
    fs.symlinkSync(owned, partial)
    const written = await take_bundle_fetch(request, port, binding)
    expect(written).toContain('rendered_png:')
    expect(fs.readFileSync(owned, 'utf8')).toBe('private')
    fs.rmSync(owned, { force: true })

    fs.rmSync(native, { recursive: true })
    fs.symlinkSync(outside, native)
    expect(await take_bundle_fetch(request, port, binding)).not.toContain('rendered_png:')
    expect(fs.readdirSync(outside)).toEqual([])
    fs.unlinkSync(native)

    fs.rmSync(board, { recursive: true })
    fs.symlinkSync(outside, board)
    expect(await take_bundle_fetch(request, port, binding)).not.toContain('rendered_png:')
    expect(fs.readdirSync(outside)).toEqual([])
    fs.unlinkSync(board)
  } finally {
    clock.mockRestore()
    server.close()
    fs.rmSync(board, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('take_bundle_fetch never follows a linked or swapped output ancestor', async () => {
  const take_id = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
  const stroke = draw_stroke('shape:bird', 300, 400, false)
  const server = mock_board_server(take_id, stroke, () => true)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const binding: Binding = { session: '0123456789abcdef', owner: 'm-1', token: 'tok-1' }
  const request = {
    id: 'ev-1',
    state: 'received',
    text: `@Fern Talked while sketching: take ${take_id}`,
  }
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-ancestors-'))
  const root = path.join(base, 'tldraw-sync')
  const sessions = path.join(root, 'sessions')
  const outside = path.join(base, 'outside')
  fs.mkdirSync(outside)

  const open = fs.openSync
  let swap: ReturnType<typeof spyOn> | null = null
  try {
    fs.symlinkSync(outside, root)
    expect(await take_bundle_fetch(request, port, binding, root)).not.toContain('rendered_png:')
    expect(fs.readdirSync(outside)).toEqual([])
    fs.unlinkSync(root)

    fs.mkdirSync(root)
    fs.symlinkSync(outside, sessions)
    expect(await take_bundle_fetch(request, port, binding, root)).not.toContain('rendered_png:')
    expect(fs.readdirSync(outside)).toEqual([])
    fs.unlinkSync(sessions)

    let swapped = false
    swap = spyOn(fs, 'openSync').mockImplementation(((...args) => {
      if (!swapped && path.basename(String(args[0])) === binding.session) {
        swapped = true
        fs.renameSync(sessions, path.join(root, 'sessions-away'))
        fs.symlinkSync(outside, sessions)
      }
      return open(...args)
    }) as typeof fs.openSync)
    expect(await take_bundle_fetch(request, port, binding, root)).toContain('rendered_png:')
    swap.mockRestore()
    expect(fs.lstatSync(sessions).isSymbolicLink()).toBe(true)
    expect(fs.readdirSync(outside)).toEqual([])
  } finally {
    swap?.mockRestore()
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('take_bundle_fetch prunes outputs, logs and older scenes', async () => {
  const take_id = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
  const stroke = draw_stroke('shape:bird', 300, 400, false)
  const server = mock_board_server(take_id, stroke, () => true)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const binding: Binding = { session: '0123456789abcdef', owner: 'm-1', token: 'tok-1' }
  const request = {
    id: 'ev-1',
    state: 'received',
    text: `@Fern Talked while sketching: take ${take_id}`,
  }
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-prune-'))
  const root = path.join(base, 'tldraw-sync')
  const agents = path.join(base, 'data', 'agents')
  const old_data = process.env.BOARD_DATA_DIR
  let now = 1_700_000_000_000
  const clock = spyOn(Date, 'now').mockImplementation(() => now)

  try {
    process.env.BOARD_DATA_DIR = path.join(base, 'data')
    fs.mkdirSync(agents, { recursive: true })
    const ended = Bun.spawnSync(['true']).pid
    const ended_log = path.join(agents, `${binding.session}-${ended}.log`)
    const live_log = path.join(agents, `${binding.session}-${process.pid}.log`)
    const old_log = (now - agent_log_kept_ms - 60_000) / 1000
    for (const log of [ended_log, live_log]) {
      fs.writeFileSync(log, 'log')
      fs.utimesSync(log, old_log, old_log)
    }

    const first = await take_bundle_fetch(request, port, binding, root)
    const first_png = /rendered_png: (\S+)/.exec(first ?? '')?.[1]
    expect(first_png).toBeDefined()
    expect(fs.existsSync(ended_log)).toBe(false)
    expect(fs.existsSync(live_log)).toBe(true)

    const native = path.dirname(first_png!)
    const partial = path.join(native, 'bundle-1-1.png.1.partial')
    const older_scene = path.join(native, 'scene-18-1.json')
    const newest_scene = path.join(native, 'scene-19-1.json')
    fs.writeFileSync(partial, '')
    fs.writeFileSync(older_scene, '{}')
    fs.writeFileSync(newest_scene, '{}')
    const old_render = (now - render_kept_ms - 60_000) / 1000
    const old_scene = (now - scene_kept_ms - 60_000) / 1000
    fs.utimesSync(first_png!, old_render, old_render)
    fs.utimesSync(partial, old_render, old_render)
    fs.utimesSync(older_scene, old_scene - 60, old_scene - 60)
    fs.utimesSync(newest_scene, old_scene, old_scene)

    now += 10
    const second = await take_bundle_fetch(request, port, binding, root)
    const second_png = /rendered_png: (\S+)/.exec(second ?? '')?.[1]
    expect(second_png).toBeDefined()
    expect(fs.existsSync(second_png!)).toBe(true)
    expect(fs.existsSync(first_png!)).toBe(false)
    expect(fs.existsSync(partial)).toBe(false)
    expect(fs.existsSync(older_scene)).toBe(false)
    expect(fs.existsSync(newest_scene)).toBe(true)
  } finally {
    clock.mockRestore()
    if (old_data === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = old_data
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('agent sees lasso order, direction, groups, repeated regions and a blank destination', () => {
  const bundle = take_bundle_format({
    takes: [{
      id: 'example',
      phrases: [{
        text: 'this one here',
        ids: ['shape:a', 'shape:b', 'shape:c'],
        lasso: [
          { hits: [1, 0, 2], crossed: 2, points: [[50, 20], [10, 20]] },
          { hits: [1], crossed: 0, points: [[15, 20]] },
          { hits: [1], crossed: 0, points: [[35, 20]] },
          { hits: [], crossed: 0, points: [[-5, 90]] },
        ],
      }],
    }],
  })
  expect(bundle).toContain([
    '    1. crossed shape:b → shape:a circled {shape:c} | 50,20 10,20',
    '    2. circled {shape:b} | 15,20',
    '    3. circled {shape:b} | 35,20',
    '    4. empty | -5,90',
  ].join('\n'))
})

test('shape summaries mark words cut at 60 characters', () => {
  const long_words =
    'Follow the red line and check every marker on the plan ' +
    'before you begin drawing'
  const shape: SceneRecord = {
    id: 'shape:long',
    typeName: 'shape',
    type: 'geo',
    parentId: 'page:a',
    x: 10,
    y: 20,
    props: { w: 120, h: 60, geo: 'rectangle', richText: rich(long_words) },
  }
  const cut_line = `"${long_words.slice(0, 60)}…"`
  expect(shape_summary_line(shape, new Map([[shape.id, shape]]))).toContain(cut_line)
  expect(selection_bundle_format([shape])).toContain(cut_line)
  expect(take_bundle_format({
    takes: [{
      id: '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55',
      page: 'page:a',
      phrases: [{ start_ms: 0, end_ms: 1000, text: 'mark the plan' }],
      shapes: [shape],
    }],
  })).toContain(cut_line)

  const whole_words = 'a'.repeat(60)
  const whole: SceneRecord = {
    ...shape,
    id: 'shape:whole',
    props: { ...shape.props, richText: rich(whole_words) },
  }
  const whole_line = shape_summary_line(whole, new Map([[whole.id, whole]]))
  expect(whole_line).toContain(`"${whole_words}"`)
  expect(whole_line).not.toContain('…"')
})

test('shape summaries keep whole characters when cutting text', () => {
  const shape: SceneRecord = {
    id: 'shape:emoji',
    typeName: 'shape',
    type: 'geo',
    parentId: 'page:a',
    x: 10,
    y: 20,
    props: { w: 120, h: 60, geo: 'rectangle', richText: rich('a' + '😀'.repeat(40)) },
  }
  const by_id = new Map([[shape.id, shape]])
  const line = shape_summary_line(shape, by_id)
  expect(line).toContain(`"a${'😀'.repeat(29)}…"`)
  expect(new TextDecoder().decode(new TextEncoder().encode(line))).toBe(line)
  const bundle = selection_bundle_format([shape])!
  expect(new TextDecoder().decode(new TextEncoder().encode(bundle))).toBe(bundle)
  const aligned: SceneRecord = {
    ...shape,
    id: 'shape:aligned',
    props: { ...shape.props, richText: rich('😀'.repeat(30)) },
  }
  expect(shape_summary_line(aligned, new Map([[aligned.id, aligned]]))).toContain(
    `"${'😀'.repeat(30)}"`,
  )
})

test('a selected child inside a frame reports no page box without its frame', () => {
  const frame: SceneRecord = {
    id: 'shape:frame',
    typeName: 'shape',
    type: 'frame',
    parentId: 'page:page',
    x: 500,
    y: 500,
    props: { w: 400, h: 400, name: 'Box' },
  }
  const child: SceneRecord = {
    id: 'shape:child',
    typeName: 'shape',
    type: 'geo',
    parentId: 'shape:frame',
    x: 10,
    y: 20,
    props: { w: 120, h: 60, geo: 'rectangle', color: 'green', richText: rich('Inside') },
  }
  const only_child = selection_bundle_format([child])!
  expect(only_child).not.toContain('page coordinates')
  const child_line = only_child.split('\n').find((line) => line.startsWith('- shape:child'))!
  expect(child_line).not.toContain('box=10,20 120x60')
  expect(child_line).toContain('relative-to=shape:frame at=10,20')
  const with_frame = selection_bundle_format([frame, child])!
  expect(with_frame).toContain('box=510,520 120x60 c=570,550')
})

test('a selected child of a rotated group reports a turned page box', () => {
  const group: SceneRecord = {
    id: 'shape:group',
    typeName: 'shape',
    type: 'group',
    parentId: 'page:a',
    x: 100,
    y: 0,
    rotation: Math.PI / 2,
    props: {},
  }
  const child: SceneRecord = {
    id: 'shape:child',
    typeName: 'shape',
    type: 'geo',
    parentId: 'shape:group',
    x: 50,
    y: 0,
    rotation: 0,
    props: { w: 20, h: 10, geo: 'rectangle', color: 'green', richText: rich('Inside') },
  }
  const bundle = selection_bundle_format([group, child])!
  const line = bundle.split('\n').find((one) => one.startsWith('- shape:child'))!
  expect(line).toContain('box=90,50 10x20 c=95,60')
  expect(line).toContain('rectangle green "Inside"')
})

test('a gone take keeps the inline copy of the other named takes in the bundle', async () => {
  const take_a = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
  const take_b = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e66'
  const bird = draw_stroke('shape:bird', 300, 400, false)
  const box = draw_stroke('shape:box', 600, 700, false)
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === `${whiteboard_path}take/read`) {
      if (url.searchParams.get('take') === take_b) {
        res.statusCode = 404
        res.end(JSON.stringify({ code: 'gone' }))
        return
      }
      res.end(
        JSON.stringify({
          id: take_a,
          page: 'page:a',
          seconds: 1,
          phrases: [{ n: 1, start_ms: 0, end_ms: 1000, text: 'A words', ids: ['shape:bird'] }],
          shapes: [bird],
        }),
      )
      return
    }
    if (url.pathname === `${whiteboard_path}native/scene`) {
      res.end(
        JSON.stringify({
          base_sequence: 19,
          records: [bird, box],
          hashes: { 'shape:bird': 'h1', 'shape:box': 'h2' },
        }),
      )
      return
    }
    res.statusCode = 503
    res.end(JSON.stringify({ code: 'stage_closed' }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const binding: Binding = { session: '0123456789abcdef', owner: 'm-1', token: 'tok-1' }
  const phrase = (text: string, id: string) => ({
    n: 1,
    start_ms: 0,
    end_ms: 1000,
    text,
    ids: [id],
    state: 'heard',
  })
  const request = {
    id: 'ev-1',
    state: 'received',
    text: `@Fern Talked while sketching: take ${take_a}\nTalked while sketching: take ${take_b}`,
    takes: [
      { id: take_a, page: 'page:a', phrases: [phrase('A words', 'shape:bird')] },
      { id: take_b, page: 'page:a', phrases: [phrase('B words', 'shape:box')] },
    ],
  }
  try {
    const bundle = await take_bundle_fetch(request, port, binding)
    expect(bundle).toContain(`Take ${take_a}`)
    expect(bundle).toContain(`Take ${take_b}`)
    expect(bundle).toContain('B words')
  } finally {
    server.close()
  }
})

test('take bundle shows phrases left out of the listener frame and how to read them', () => {
  const take_id = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
  const read_with = `whiteboard-take --binding <file> --take ${take_id} --out <file>`
  const bundle = take_bundle_format({
    takes: [{
      id: take_id,
      page: 'page:a',
      phrases: [{ start_ms: 0, end_ms: 1000, text: 'A words', ids: ['shape:bird'] }],
      phrases_omitted: 27,
      read_with,
    }],
  })
  expect(bundle).toContain('… and 27 more (use whiteboard-take for full phrases)')
  expect(bundle).toContain(`read the whole take with: ${read_with}`)

  const whole = take_bundle_format({
    takes: [{
      id: take_id,
      phrases: [{ start_ms: 0, end_ms: 1000, text: 'A words' }],
      phrases_omitted: 0,
    }],
  })
  expect(whole).not.toContain('more')
  expect(whole).not.toContain('read the whole take with')
})

test('a take bundle distinguishes unheard and pending phrases from silent ones', () => {
  const bundle = take_bundle_format({
    takes: [{
      id: '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55',
      phrases: [
        { n: 1, start_ms: 0, end_ms: 1000, text: 'Make it blue', state: 'heard' },
        { n: 2, start_ms: 1000, end_ms: 2000, state: 'unheard' },
        { n: 3, start_ms: 2000, end_ms: 3000, state: 'closed' },
        { n: 4, start_ms: 3000, end_ms: 4000, state: 'open' },
        { n: 5, start_ms: 4000, end_ms: 5000, state: 'silent' },
      ],
    }],
  })
  expect(bundle).toContain('"Make it blue"')
  expect(bundle).toContain('[1.0-2.0s] (not heard)')
  expect(bundle).toContain('[2.0-3.0s] (not yet heard)')
  expect(bundle).toContain('[3.0-4.0s] (not yet heard)')
  expect(bundle).toContain('[4.0-5.0s] (silent)')
})
