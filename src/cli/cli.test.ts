// Exercise the deployed process interface against private temporary storage and a harmless opener.
import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { test_pen_draw, test_stage_open } from '../simulation/test_pen'
import { stage_lent_url } from '../shared/board_render'
import { png_blank } from '../shared/png'
import { process_alive } from '../server/server_state'
import { port_answers, port_any, port_free, port_hold } from './board_process'
import { port_pick } from './commands'
import { folder_ensure } from './board_context'
import { cli, cli_harness, png, protocol, type Json } from './cli_test_harness'

const { directory_create, daemon, draw, cleanup } = cli_harness()
afterEach(cleanup)

const retired = [
  'whiteboard-publish',
  'whiteboard-preview',
  'whiteboard-snapshot',
  'cleanup-restore',
  'cleanup-snapshot',
  'cleanup-compose',
  'cleanup-publish',
]

test('help describes native operations and omits retired commands', async () => {
  const top = (await cli(directory_create(), '--help')).stdout
  expect(top).toContain('Usage: yink <command>')
  expect(top).toContain('yink fetch --json')
  expect(top).toContain('next_action')
  for (const name of retired) expect(top).not.toContain(name)
})

test('install help describes configuring agents', async () => {
  const install = (await cli(directory_create(), 'install', '--help')).stdout
  expect(install).toContain('YINK_VOICE_KEY')
  expect(install).toContain('~/.config/tldraw-sync/agents.toml')
  expect(install).toContain('under yink.app')
})

for (const [command, detail] of [
  ['update', 'https://yink.app/install'],
  ['start', '--port <n>'],
  ['whiteboard-edit', 'base_hash'],
  ['whiteboard-link', `--protocol ${protocol}`],
] as const) {
  test(`help for ${command}`, async () => {
    const args = command === 'start' ? ['help', command] : [command, '--help']
    expect((await cli(directory_create(), ...args)).stdout).toContain(detail)
  })
}

for (const name of retired) {
  test(`retired command ${name} fails`, async () => {
    const rejected = await cli(directory_create(), name, '--json')
    expect(rejected.exit_code).toBe(1)
    expect(rejected.json).toMatchObject({
      code: 'usage_error',
      next_action: { action: 'fix_usage' },
    })
  })
}

for (const args of [
  ['start', '--port', 'abc'],
  ['fetch', '--colour'],
  ['fetch', '--session', '../x'],
]) {
  test(`unsupported arguments fail for ${args.join(' ')}`, async () => {
    expect((await cli(directory_create(), ...args, '--json')).json.code).toBe('usage_error')
  })
}

test('start, fetch and stop are idempotent and ink and PNG survive restart', async () => {
  const board = await daemon()
  const { dir, run, start, started } = board
  expect(await start()).toMatchObject({ code: 'already_running', pid: started.pid })
  expect(await run('fetch', '--no-open')).toMatchObject({ exit_code: 3, code: 'board_empty' })
  const document_hash = await draw(board, 'default')
  const out = path.join(dir, 'out', 'drawing.png')
  expect(await run('fetch', '--no-open', '--out', out)).toMatchObject({ path: out, document_hash })
  expect(fs.readFileSync(out)).toEqual(Buffer.from(png))
  expect((await cli(dir, 'fetch', '--no-open', '--quiet', '--out', out)).stdout).toBe(`${out}\n`)
  expect((await run('stop')).code).toBe('stopped')
  expect(process_alive(started.pid)).toBe(false)
  expect(fs.existsSync(path.join(dir, 'server.json'))).toBe(false)
  expect((await run('stop')).code).toBe('already_stopped')
  await start()
  expect(await run('fetch', '--no-open')).toMatchObject({ code: 'image_saved', document_hash })
}, 30_000)

test('a stale process file permits startup and a busy port is never selected', async () => {
  const dir = directory_create()
  const port = await port_any()
  fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ pid: 999_999, port }))
  expect((await cli(dir, 'status', '--json')).exit_code).toBe(2)
  expect((await cli(dir, 'start', '--no-open', '--json', '--port', String(port))).json.code).toBe(
    'started',
  )
  expect(await port_free(port)).toBe(false)
  const picked = await port_pick(port)
  expect(typeof picked === 'number' ? picked : picked.code).toBe('port_busy')
  expect(await port_pick(null)).toBeGreaterThan(0)
  await cli(dir, 'stop', '--json')
  expect(await port_free(port)).toBe(true)
}, 30_000)

// A page left open keeps trying its board's port while the board restarts. One that connected
// in the moment the port was tried, and waited, held that check open for good: `serve` never
// started, on GitHub's Mac once in sixty starts.
test('a port is found free while a caller keeps trying it', async () => {
  const port = await port_any()
  const held: net.Socket[] = []
  let trying = true
  const knock = () => {
    if (!trying) return
    const caller = net.connect({ host: '127.0.0.1', port })
    caller.once('connect', () => held.push(caller))
    caller.once('close', () => setImmediate(knock))
    caller.once('error', () => {})
  }
  for (let callers = 0; callers < 4; callers++) knock()

  try {
    for (let checks = 0; checks < 20; checks++) expect(await port_free(port)).toBe(true)
  } finally {
    trying = false
    for (const caller of held) caller.destroy()
  }
})

// Linux now and then gives a connection the port it is going to as the port it leaves from: with
// nothing listening, it meets itself. The port check took that for a program: on GitHub's Linux
// `serve` gave up on a free port and a journey's board did not start. Unheld, a free port among
// those the system gives out answers its own caller once in some fourteen thousand tries; held, as
// the check holds it, never. macOS refuses such a connection, so only Linux can show it.
test.skipIf(process.platform !== 'linux')(
  'a held port never answers the check with the check\'s own connection',
  async () => {
    const range = fs.readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8')
    const [first, last] = range.trim().split(/\s+/).map(Number) as [number, number]
    const even_first = first + (first % 2)
    let port = 0
    // An even port: the system gives those to connections first.
    do port = even_first + 2 * Math.floor(Math.random() * ((last - even_first) / 2))
    while (!(await port_free(port)))
    const release = await port_hold(port)
    let answers_count = 0

    try {
      for (let tries = 0; tries < 100_000; tries++) {
        if (await port_answers('127.0.0.1', port)) answers_count += 1
      }
    } finally {
      await release()
    }

    expect(answers_count).toBe(0)
    expect(await port_free(port)).toBe(true)
  },
  120_000,
)

test('a port chosen for the board is a valid free port', async () => {
  for (let tries = 0; tries < 200; tries++) {
    const port = await port_any()
    expect(port).toBeGreaterThanOrEqual(49152)
    expect(port).toBeLessThan(65536)
  }
})

test('capture follows home, but explicit retired targets never do', async () => {
  const board = await daemon()
  const { dir, run, origin } = board
  const created = await run('session-create')
  const id = created.session.id
  expect(created.stage_url).toEndWith(`/s/${id}`)
  expect((await run('session-list')).sessions.map((s: Json) => s.id)).toEqual(['default', id])
  const document_hash = await draw(board, id)
  expect(await run('status')).toMatchObject({ session: 'default', shapes_count: 0 })
  expect(await run('session-rename', '--session', id, '--name', 'Mine')).toMatchObject({
    code: 'session_renamed',
    session: { name: 'Mine' },
  })
  const remove = async (session: string) => {
    const response = await fetch(`${origin}/api/sessions/delete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session }),
    })
    expect(response.status).toBe(200)
  }
  await remove('default')
  await run('stop')
  await board.start()
  expect(await run('status')).toMatchObject({ session: id, session_name: 'Mine', linked: false })
  const captured = await run('fetch', '--no-open')
  expect(captured).toMatchObject({ code: 'image_saved', session: id, document_hash })
  expect(captured.path).toContain(path.join('sessions', id))
  const out = path.join(dir, 'absent.png')
  expect((await run('fetch', '--session', 'default', '--out', out)).code).toBe('unknown_session')
  expect(fs.existsSync(out)).toBe(false)
  // The board's folder goes with it, and nothing its code link leads to.
  const home = path.join(dir, 'home')
  const code = fs.mkdtempSync(path.join(dir, 'code-'))
  const { folder } = folder_ensure(home, id, 'Mine')
  fs.symlinkSync(code, path.join(folder, 'code'))
  await remove(id)
  expect(fs.existsSync(folder)).toBe(false)
  expect(fs.existsSync(code)).toBe(true)
  expect(fs.existsSync(path.join(home, 'parts'))).toBe(true)
  expect((await run('session-list')).sessions).toEqual([])
  expect((await run('status')).code).toBe('no_boards')
  expect((await run('status', '--session', id)).code).toBe('unknown_session')
  const next = (await run('session-create')).session.id
  expect(next).not.toBe(id)
  expect((await run('status')).session).toBe(next)
}, 60_000)

// A linked board with one square, and a stage that answers as the Mac page does: a picture
// for shapes, nothing in an area. Each request it heard is kept.
async function render_board() {
  const board = await daemon()
  const { dir, run, origin, port } = board
  const file = path.join(dir, 'render-binding')
  const linked = await run('whiteboard-link', '--protocol', protocol, '--owner', 'r', '--out', file)
  expect(linked.code).toBe('linked')
  const session = String(linked.session)
  const render = (...args: string[]) => run('whiteboard-render', '--binding', file, ...args)
  const drawn = async () => (await run('status', '--session', session)).shapes_count === 1
  await test_pen_draw(port, 'shape:pen-r', drawn, session)
  const png_bytes = Buffer.from(png_blank()).toString('base64')
  const box = { id: 'shape:pen-r', type: 'geo', x: 0, y: 0, w: 10, h: 10 }
  const heard: Json[] = []
  const answer = (id: string, body: Json) =>
    fetch(`${origin}/api/render?session=${session}&request=${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const stage = (data: unknown) => {
    const asked = data as Json
    heard.push(asked)
    const bounds = { x: -32, y: -32, w: 74, h: 74 }
    const { document_hash } = asked
    const picture = {
      document_hash, bounds, scale: 2, shapes: [box], shapes_count: 1, png: png_bytes,
    }
    void answer(asked.id, asked.area ? { error: 'nothing_there' } : picture)
  }
  const stage_open = () => test_stage_open(port, session, stage)
  return { board, linked, session, render, box, heard, answer, stage_open }
}

test('whiteboard-render asks the open stage and saves its picture with the boxes', async () => {
  const { board, session, render, box, heard, answer, stage_open } = await render_board()
  expect(await render()).toMatchObject({ code: 'usage_error', exit_code: 1 })
  expect((await render('--area', '0,0,0,1')).code).toBe('usage_error')

  // An id the board does not hold is told by the board, with no stage asked.
  expect(await render('--shapes', 'shape:pen-r,shape:gone', '--no-open')).toMatchObject({
    code: 'unknown_shapes',
    missing: ['shape:gone'],
  })
  expect(await render('--shapes', 'shape:pen-r', '--no-open')).toMatchObject({
    code: 'stage_closed',
    exit_code: 4,
  })
  const close = await stage_open()

  try {
    const out = path.join(board.dir, 'out', 'render.png')
    expect(await render('--shapes', 'shape:pen-r', '--out', out)).toEqual({
      status: 'success',
      code: 'render_saved',
      path: out,
      session,
      document_hash: (await board.run('status', '--session', session)).document_hash,
      bounds: { x: -32, y: -32, w: 74, h: 74 },
      scale: 2,
      width: 64,
      height: 64,
      shapes: [box],
      shapes_count: 1,
    })
    expect(fs.readFileSync(out)).toEqual(Buffer.from(png_blank()))
    expect(heard).toMatchObject([{ type: 'render', shapes: ['shape:pen-r'] }])
    const empty = await render('--area=-500,-500,10,10')
    expect(empty).toMatchObject({ code: 'area_empty', exit_code: 3 })

    // An answer comes once: a late one, or one to a request never made, finds nothing waiting.
    expect((await answer(heard[0]!.id, { error: 'nothing_there' })).status).toBe(404)
    expect((await answer('not-a-request', { error: 'nothing_there' })).status).toBe(400)
  } finally {
    close()
  }
}, 30_000)

test('whiteboard-render opens the board stage when none is open, as fetch does', async () => {
  const { board, linked, render, stage_open } = await render_board()
  const opened = path.join(board.dir, 'opened')
  const opener =
    '#!/bin/sh\ncd "$BOARD_DATA_DIR" && printf "%s" "$1" > opening && mv opening opened\n'

  for (const name of ['open', 'xdg-open']) fs.writeFileSync(path.join(board.dir, name), opener)

  const rendering = render('--shapes', 'shape:pen-r')

  for (let n = 0; n < 100 && !fs.existsSync(opened); n++) await Bun.sleep(50)

  // At an address that says an agent opened it: such a stage closes itself when it is done with.
  expect(fs.readFileSync(opened, 'utf8')).toBe(stage_lent_url(linked.stage_url))
  const close = await stage_open()

  try {
    const saved = await rendering
    expect(saved).toMatchObject({ code: 'render_saved', width: 64, height: 64 })
    expect(fs.readFileSync(saved.path)).toEqual(Buffer.from(png_blank()))
  } finally {
    close()
  }
}, 30_000)
