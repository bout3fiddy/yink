import { expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  area_parse,
  render_answer_read,
  render_ask_read,
  render_ids_count_max,
  render_requests_count_max,
  render_route,
  render_scale,
  render_shapes_listed_max,
  render_wait_ms_max,
  shape_ids_parse,
  type RenderRequest,
} from '../shared/board_render'
import { path_status } from '../shared/constants'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import { BoardRenders, type RenderResult } from '../server/board_renders'
import { VirtualTime } from '../simulation/virtual_time'
import type { Options } from './commands'
import { agent_log_kept_ms, render_kept_ms, scene_kept_ms } from './native_commands'
import { render_ask_of, render_command } from './whiteboard_render'

const ask_of = (flags: Partial<Options>) => render_ask_of(flags as Options)
const ids = (count: number) => Array.from({ length: count }, (_, n) => `shape:s${n}`)

test('the flags name shapes or one area, never both or neither', () => {
  expect(ask_of({ shapes: 'shape:a,shape:b' })).toEqual({ shapes: ['shape:a', 'shape:b'] })
  expect(ask_of({ area: '-100,50.5,300,200' })).toEqual({
    area: { x: -100, y: 50.5, w: 300, h: 200 },
  })

  for (const flags of [
    {},
    { shapes: 'shape:a', area: '0,0,10,10' },
    { shapes: '' },
    { shapes: 'a' },
    { shapes: 'shape:a,shape:a' },
    { shapes: 'shape:a,,shape:b' },
    { shapes: 'shape:a b' },
    { shapes: ids(render_ids_count_max + 1).join(',') },
    { area: '0,0,10' },
    { area: '0,0,10,10,10' },
    { area: '0,0,0,10' },
    { area: '0,0,10,-1' },
    { area: '0,0,1e3,10' },
    { area: 'x,0,10,10' },
    { area: '0,0,100001,10' },
    { area: '2000000,0,10,10' },
  ]) {
    const outcome = ask_of(flags)
    expect('kind' in outcome && outcome.code, JSON.stringify(flags)).toBe('usage_error')
  }

  expect(shape_ids_parse(ids(render_ids_count_max).join(','))).toHaveLength(render_ids_count_max)
  expect(area_parse(' 1 , 2 , 3 , 4 ')).toEqual({ x: 1, y: 2, w: 3, h: 4 })
  expect(area_parse(`${'1,'.repeat(70)}1`)).toBeNull()
})

test('a host body is read as exactly one ask', () => {
  expect(render_ask_read({ shapes: ['shape:a'] })).toEqual({ shapes: ['shape:a'] })
  expect(render_ask_read({ area: { x: 0, y: 0, w: 1, h: 1 } })).toEqual({
    area: { x: 0, y: 0, w: 1, h: 1 },
  })
  expect(render_ask_read({ area: { x: 0, y: 0, w: 1, h: 1 }, page: 'page:b' })).toEqual({
    area: { x: 0, y: 0, w: 1, h: 1 },
    page: 'page:b',
  })

  for (const body of [
    null,
    [],
    'shapes',
    {},
    { shapes: [] },
    { shapes: ['shape:a'], area: { x: 0, y: 0, w: 1, h: 1 } },
    { shapes: ['shape:a'], scale: 4 },
    { area: { x: 0, y: 0, w: 1 } },
    { area: { x: 0, y: 0, w: 1, h: 1, z: 1 } },
    { area: { x: 0, y: 0, w: 1, h: Infinity } },
    { area: { x: '0', y: 0, w: 1, h: 1 } },
    { shapes: ids(render_ids_count_max + 1) },
    { shapes: ['shape:a'], page: 'page:b' },
    { area: { x: 0, y: 0, w: 1, h: 1 }, page: 'shape:b' },
  ]) {
    expect(render_ask_read(body), JSON.stringify(body)).toBeNull()
  }
})

test('a picture is sharp for a small box and capped for a large one', () => {
  expect(render_scale({ x: 0, y: 0, w: 300, h: 200 })).toBe(2)
  expect(render_scale({ x: 0, y: 0, w: 3072, h: 10 })).toBe(1)
  expect(render_scale({ x: 0, y: 0, w: 10, h: 30720 })).toBeCloseTo(0.1)
})

const picture = {
  document_hash: 'a'.repeat(16),
  bounds: { x: 0, y: 0, w: 100, h: 50 },
  scale: 2,
  shapes: [{ id: 'shape:t', type: 'text', x: 1, y: 2, w: 80, h: 40 }],
  shapes_count: 1,
  png: 'iVBORw0KGgo=',
}

test('a stage answer is a picture with its boxes, or why there is none', () => {
  expect(render_answer_read(picture)).toEqual(picture)
  expect(render_answer_read({ error: 'nothing_there' })).toEqual({ error: 'nothing_there' })
  expect(render_answer_read({ error: 'unknown_shapes', missing: ['shape:x'] })).toEqual({
    error: 'unknown_shapes',
    missing: ['shape:x'],
  })
  const listed = Array(render_shapes_listed_max + 1).fill(picture.shapes[0])

  for (const answer of [
    { error: 'unknown_shapes', missing: [] },
    { error: 'other' },
    { ...picture, scale: 3 },
    { ...picture, png: '' },
    { ...picture, document_hash: 'nope' },
    { ...picture, shapes_count: 0 },
    { ...picture, shapes: listed, shapes_count: listed.length },
    { ...picture, shapes: [{ ...picture.shapes[0], h: -1 }] },
    { ...picture, shapes: [{ ...picture.shapes[0], id: 'x' }] },
    { ...picture, bounds: { x: 0, y: 0, w: 0, h: 1 } },
  ]) {
    expect(render_answer_read(answer), JSON.stringify(answer).slice(0, 80)).toBeNull()
  }
})

const request = (id: string): RenderRequest => ({
  type: 'render',
  id,
  document_hash: 'a'.repeat(16),
  shapes: ['shape:a'],
})
const id_of = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

test('a request waits for its first answer, a bounded while, while its board is open', async () => {
  const time = new VirtualTime()
  const renders = new BoardRenders(time)
  expect(await renders.ask(request(id_of(0)), () => 0)).toEqual({ kind: 'stage_absent' })

  const sent: RenderRequest[] = []
  const answered = renders.ask(request(id_of(1)), (message) => sent.push(message, message))
  expect(sent.map((message) => message.id)).toEqual([id_of(1), id_of(1)])
  expect(renders.idle()).toBe(false)
  expect(renders.answer(id_of(1), { error: 'nothing_there' })).toBe(true)
  expect(renders.answer(id_of(1), { error: 'render_failed' })).toBe(false)
  expect(await answered).toEqual({ kind: 'answer', answer: { error: 'nothing_there' } })
  expect(renders.idle()).toBe(true)

  const slow = renders.ask(request(id_of(2)), () => 1)
  let settled: RenderResult | null = null
  void slow.then((result) => (settled = result))
  time.run_next(time.now_ms() + render_wait_ms_max - 1)
  await Promise.resolve()
  expect(settled).toBeNull()
  time.run_next(time.now_ms() + 1)
  expect(await slow).toEqual({ kind: 'stage_slow' })

  const count = render_requests_count_max
  const asked = (n: number) => renders.ask(request(id_of(10 + n)), () => 1)
  const waiting = Array.from({ length: count }, (_, n) => asked(n))
  expect(await renders.ask(request(id_of(99)), () => 1)).toEqual({ kind: 'busy' })
  renders.close()
  expect(await Promise.all(waiting)).toEqual(Array(count).fill({ kind: 'busy' }))
  expect(renders.idle()).toBe(true)
})

test('a local stage can answer during dispatch without losing its receipt', async () => {
  const renders = new BoardRenders(new VirtualTime())
  const result = renders.ask(request(id_of(42)), ({ id }) => {
    renders.answer(id, { error: 'nothing_there' })
    return 1
  })
  expect(renders.idle()).toBe(true)
  expect(await result).toEqual({ kind: 'answer', answer: { error: 'nothing_there' } })
})

const tiny_png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

async function render_server_start(session: string) {
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === path_status) {
      res.end(
        JSON.stringify({ app: 'tldraw-sync', pid: process.pid, port, session, native_only: true }),
      )
      return
    }
    if (url.pathname === `${whiteboard_path}${render_route}`) {
      res.end(
        JSON.stringify({
          session,
          document_hash: 'a'.repeat(16),
          bounds: { x: 0, y: 0, w: 1, h: 1 },
          scale: 1,
          width: 1,
          height: 1,
          shapes: [],
          shapes_count: 0,
          png: tiny_png,
        }),
      )
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  return { server, port }
}

test('render_command avoids output links and prunes old renders', async () => {
  const session = '0123456789abcdef'
  const now = 1_700_000_000_000
  const { server, port } = await render_server_start(session)
  const binding: Binding = { session, owner: 'm-1', token: 'tok-1' }
  const options = { no_open: true, out: null, session, shapes: 'shape:a' } as Options
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'render-links-'))
  const data = path.join(base, 'data')
  const root = path.join(base, 'tldraw-sync')
  const sessions = path.join(root, 'sessions')
  const board = path.join(sessions, session)
  const native = path.join(board, 'native')
  const outside = path.join(base, 'outside')
  const victim = path.join(outside, 'victim.png')
  const old_data = process.env.BOARD_DATA_DIR
  const clock = spyOn(Date, 'now').mockReturnValue(now)

  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    process.env.BOARD_DATA_DIR = data
    fs.mkdirSync(native, { recursive: true })
    fs.mkdirSync(outside)
    fs.writeFileSync(victim, 'private')

    const file = path.join(native, `render-${now}-${process.pid}.png`)
    const old_render = path.join(native, 'render-1-1.png')
    const newest_scene = path.join(native, 'scene-19-1.json')
    fs.writeFileSync(old_render, '')
    fs.writeFileSync(newest_scene, '{}')
    fs.utimesSync(old_render, 0, (now - render_kept_ms - 60_000) / 1000)
    fs.utimesSync(newest_scene, 0, (now - scene_kept_ms - 60_000) / 1000)
    fs.symlinkSync(victim, `${file}.${process.pid}.partial`)
    fs.symlinkSync(victim, file)

    const saved = await render_command(binding, options, root)
    expect(saved).toMatchObject({ kind: 'success', code: 'render_saved' })
    expect(fs.readFileSync(victim, 'utf8')).toBe('private')
    expect(fs.existsSync(old_render)).toBe(false)
    expect(fs.existsSync(newest_scene)).toBe(true)
    fs.rmSync(victim)

    for (const [parent, link] of [
      [native, native],
      [board, board],
      [sessions, sessions],
      [root, root],
    ] as const) {
      fs.rmSync(parent, { recursive: true, force: true })
      fs.symlinkSync(outside, link)
      const refused = await render_command(binding, options, root)
      expect(refused).toMatchObject({ kind: 'failure', code: 'render_not_saved' })
      expect(fs.readdirSync(outside)).toEqual([])
      fs.unlinkSync(link)
    }
  } finally {
    clock.mockRestore()
    if (old_data === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = old_data
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('render_command keeps writing inside the held folder when sessions is swapped', async () => {
  const session = '0123456789abcdef'
  const { server, port } = await render_server_start(session)
  const binding: Binding = { session, owner: 'm-1', token: 'tok-1' }
  const options = { no_open: true, out: null, session, shapes: 'shape:a' } as Options
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'render-swap-'))
  const data = path.join(base, 'data')
  const root = path.join(base, 'tldraw-sync')
  const sessions = path.join(root, 'sessions')
  const outside = path.join(base, 'outside')
  const old_data = process.env.BOARD_DATA_DIR
  const open = fs.openSync
  let swapped = false
  let swap: ReturnType<typeof spyOn> | null = null

  try {
    fs.mkdirSync(data, { recursive: true })
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    process.env.BOARD_DATA_DIR = data
    swap = spyOn(fs, 'openSync').mockImplementation(((...args) => {
      if (!swapped && path.basename(String(args[0])) === session) {
        swapped = true
        fs.renameSync(sessions, path.join(root, 'sessions-away'))
        fs.symlinkSync(outside, sessions)
      }
      return open(...args)
    }) as typeof fs.openSync)

    const saved = await render_command(binding, options, root)
    swap.mockRestore()
    expect(saved).toMatchObject({ kind: 'success', code: 'render_saved' })
    expect(fs.lstatSync(sessions).isSymbolicLink()).toBe(true)
    expect(fs.readdirSync(outside)).toEqual([])
  } finally {
    swap?.mockRestore()
    if (old_data === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = old_data
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('render_command prunes aged logs of ended agent hosts', async () => {
  const session = '0123456789abcdef'
  const now = 1_700_000_000_000
  const { server, port } = await render_server_start(session)
  const binding: Binding = { session, owner: 'm-1', token: 'tok-1' }
  const options = { no_open: true, out: null, session, shapes: 'shape:a' } as Options
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'render-logs-'))
  const data = path.join(base, 'data')
  const agents = path.join(data, 'agents')
  const root = path.join(base, 'tldraw-sync')
  const old_data = process.env.BOARD_DATA_DIR
  const clock = spyOn(Date, 'now').mockReturnValue(now)

  try {
    fs.mkdirSync(agents, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    process.env.BOARD_DATA_DIR = data
    const ended = Bun.spawnSync(['true']).pid
    const ended_log = path.join(agents, `${session}-${ended}.log`)
    const live_log = path.join(agents, `${session}-${process.pid}.log`)
    const old_log = (now - agent_log_kept_ms - 60_000) / 1000
    for (const log of [ended_log, live_log]) {
      fs.writeFileSync(log, 'log')
      fs.utimesSync(log, old_log, old_log)
    }

    const saved = await render_command(binding, options, root)
    expect(saved).toMatchObject({ kind: 'success', code: 'render_saved' })
    expect(fs.existsSync(ended_log)).toBe(false)
    expect(fs.existsSync(live_log)).toBe(true)
  } finally {
    clock.mockRestore()
    if (old_data === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = old_data
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('render_command never follows a linked agents folder during cleanup', async () => {
  const session = '0123456789abcdef'
  const now = 1_700_000_000_000
  const { server, port } = await render_server_start(session)
  const binding: Binding = { session, owner: 'm-1', token: 'tok-1' }
  const options = { no_open: true, out: null, session, shapes: 'shape:a' } as Options
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'render-linked-agents-')))
  const data = path.join(base, 'data')
  const root = path.join(base, 'output')
  const outside = path.join(base, 'outside')
  const agents = path.join(data, 'agents')
  const old_data = process.env.BOARD_DATA_DIR
  const clock = spyOn(Date, 'now').mockReturnValue(now)

  try {
    fs.mkdirSync(data, { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.symlinkSync(outside, agents)
    process.env.BOARD_DATA_DIR = data

    const ended = Bun.spawnSync(['true']).pid
    const victim = path.join(outside, `${session}-${ended}.log`)
    fs.writeFileSync(victim, 'retained outside file')
    const old_log = (now - agent_log_kept_ms - 60_000) / 1000
    fs.utimesSync(victim, old_log, old_log)

    const saved = await render_command(binding, options, root)
    expect(saved).toMatchObject({ kind: 'success', code: 'render_saved' })
    expect(fs.existsSync(victim)).toBe(true)
  } finally {
    clock.mockRestore()
    if (old_data === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = old_data
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('a render that cannot write its output file says so plainly', async () => {
  const session = '0123456789abcdef'
  const { server, port } = await render_server_start(session)
  const binding: Binding = { session, owner: 'm-1', token: 'tok-1' }
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'render-out-'))
  const data = path.join(base, 'data')
  const blocked = path.join(base, 'blocked')
  const old_data = process.env.BOARD_DATA_DIR

  try {
    fs.mkdirSync(data)
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(blocked, 'not a directory')
    process.env.BOARD_DATA_DIR = data
    const options = {
      no_open: true,
      out: path.join(blocked, 'sub', 'render.png'),
      session,
      shapes: 'shape:a',
    } as Options
    let outcome: Awaited<ReturnType<typeof render_command>> | null = null
    try {
      outcome = await render_command(binding, options, path.join(base, 'output'))
    } catch {
      outcome = null
    }
    expect(outcome).toMatchObject({ kind: 'failure', code: 'render_not_saved' })
    if (outcome?.kind === 'failure') {
      expect(outcome.message).toMatch(/rendered picture/i)
      expect(outcome.next_action).toEqual({
        action: 'fix_usage',
        command: 'yink whiteboard-render --out <file>',
      })
    }
  } finally {
    if (old_data === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = old_data
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('render_command flushes the picture before renaming and the folder after', async () => {
  const session = '0123456789abcdef'
  const { server, port } = await render_server_start(session)
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'render-flush-'))
  const data = path.join(base, 'data')
  const out = path.join(base, 'out', 'picture.png')
  const old_data = process.env.BOARD_DATA_DIR
  const events: string[] = []
  const opened = new Map<number, string>()
  let open: ReturnType<typeof spyOn> | null = null
  let fsync: ReturnType<typeof spyOn> | null = null
  let rename: ReturnType<typeof spyOn> | null = null
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    process.env.BOARD_DATA_DIR = data
    const real_open = fs.openSync
    const real_fsync = fs.fsyncSync
    const real_rename = fs.renameSync
    open = spyOn(fs, 'openSync').mockImplementation(((...args: Parameters<typeof real_open>) => {
      const fd = real_open(...args)
      opened.set(fd, String(args[0]))
      return fd
    }) as typeof real_open)
    fsync = spyOn(fs, 'fsyncSync').mockImplementation(((fd: number) => {
      const where = opened.get(fd)
      if (where !== undefined) events.push(`fsync ${path.relative(base, where)}`)
      return real_fsync(fd)
    }) as typeof real_fsync)
    rename = spyOn(fs, 'renameSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      events.push(`rename ${path.relative(base, String(from))}`)
      return real_rename(from, to)
    }) as typeof real_rename)
    const saved = await render_command(
      { session, owner: 'm-1', token: 'tok-1' },
      { no_open: true, out, session, shapes: 'shape:a' } as Options,
    )
    expect(saved).toMatchObject({ kind: 'success', code: 'render_saved' })
    const renamed = events.findIndex((event) => event.startsWith('rename '))
    expect(renamed).toBeGreaterThanOrEqual(0)
    expect(events.slice(0, renamed).some((event) => event.includes('picture.png.'))).toBe(true)
    expect(events.slice(renamed + 1)).toContain('fsync out')
  } finally {
    open?.mockRestore()
    fsync?.mockRestore()
    rename?.mockRestore()
    if (old_data === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = old_data
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('a render saved into a folder it cannot list is reported saved', async () => {
  const session = '0123456789abcdef'
  const { server, port } = await render_server_start(session)
  const binding: Binding = { session, owner: 'm-1', token: 'tok-1' }
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'render-drop-')))
  const data = path.join(base, 'data')
  const drop = path.join(base, 'drop')
  const out = path.join(drop, 'render.png')
  const old_data = process.env.BOARD_DATA_DIR
  try {
    fs.mkdirSync(data)
    fs.mkdirSync(drop)
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    process.env.BOARD_DATA_DIR = data
    fs.chmodSync(drop, 0o300)
    const options = { no_open: true, out, session, shapes: 'shape:a' } as Options
    const saved = await render_command(binding, options)
    expect(saved).toMatchObject({ kind: 'success', code: 'render_saved' })
    expect(fs.readFileSync(out)).toEqual(Buffer.from(tiny_png, 'base64'))
  } finally {
    fs.chmodSync(drop, 0o700)
    if (old_data === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = old_data
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('a render save to a long but legal new file name succeeds', async () => {
  const session = '0123456789abcdef'
  const { server, port } = await render_server_start(session)
  const binding: Binding = { session, owner: 'm-1', token: 'tok-1' }
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'render-long-'))
  const data = path.join(base, 'data')
  const prior = process.env.BOARD_DATA_DIR
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    process.env.BOARD_DATA_DIR = data
    const out = path.join(base, `${'a'.repeat(249)}.png`)
    const options = { no_open: true, out, session, shapes: 'shape:a' } as Options
    const saved = await render_command(binding, options, base)
    expect(saved).toMatchObject({ kind: 'success', code: 'render_saved' })
    expect(fs.readFileSync(out).equals(Buffer.from(tiny_png, 'base64'))).toBe(true)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('a render to a file sweeps dead working copies and keeps other files', async () => {
  const session = '0123456789abcdef'
  const { server, port } = await render_server_start(session)
  const binding: Binding = { session, owner: 'm-1', token: 'tok-1' }
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'render-sweep-')))
  const data = path.join(base, 'data')
  const out = path.join(base, 'picture.png')
  const old_data = process.env.BOARD_DATA_DIR
  const keeper = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
  })
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    process.env.BOARD_DATA_DIR = data
    const dead = Bun.spawnSync([process.execPath, '-e', '']).pid
    const orphan = `${out}.${dead}.partial`
    const live = `${out}.${keeper.pid}.partial`
    const other = path.join(base, 'other.png.bak')
    fs.writeFileSync(orphan, 'stale picture working copy', { mode: 0o600 })
    fs.writeFileSync(live, 'live\n', { mode: 0o600 })
    fs.writeFileSync(other, 'backup\n', { mode: 0o600 })
    const options = { no_open: true, out, session, shapes: 'shape:a' } as Options
    const saved = await render_command(binding, options)
    expect(saved).toMatchObject({ kind: 'success', code: 'render_saved' })
    expect(fs.readFileSync(out).equals(Buffer.from(tiny_png, 'base64'))).toBe(true)
    expect(fs.existsSync(live)).toBe(true)
    expect(fs.existsSync(other)).toBe(true)
    expect(fs.existsSync(orphan)).toBe(false)
  } finally {
    keeper.kill()
    await keeper.exited
    if (old_data === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = old_data
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})
