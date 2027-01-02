import { expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
const entry = path.join(import.meta.dir, 'main.ts')
const session = '0123456789abcdef'
const event = '00000000-0003-7aaa-8000-000000000003'
const video = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(300_000, 7)])
const sha256 = createHash('sha256').update(video).digest('hex')
const first_chunk = 4096
async function fake_board() {
  let full = false
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        app: 'tldraw-sync', port: (server.address() as { port: number }).port,
        pid: process.pid, session: null,
      }))
    } else if (url.pathname !== '/api/whiteboard/video' ||
      url.searchParams.get('session') !== session || url.searchParams.get('event') !== event) {
      response.writeHead(404)
      response.end()
    } else {
      response.writeHead(200, {
        'content-type': 'video/mp4', 'content-length': String(video.length),
        'x-video-sha256': sha256,
      })
      if (full) response.end(video)
      else response.write(video.subarray(0, first_chunk))
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as { port: number }).port,
    set_full: (value: boolean) => { full = value },
    stop: () => { server.closeAllConnections(); server.close() },
  }
}
function download(dir: string, binding: string, out: string) {
  return Bun.spawn([
    process.execPath, entry, 'whiteboard-video', '--binding', binding,
    '--event', event, '--out', out, '--json',
  ], {
    cwd: dir, env: { ...process.env, BOARD_DATA_DIR: dir },
    stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  })
}
test('an interrupted video download leaves no file and a later save succeeds', async () => {
  const board = await fake_board()
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-cli-')))
  try {
    fs.writeFileSync(path.join(dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: board.port }))
    const binding = path.join(dir, 'binding')
    fs.writeFileSync(binding, JSON.stringify({ session, owner: 'owner', token: 'a'.repeat(64) }),
      { mode: 0o600 })
    const out = path.join(dir, 'film.mp4')
    const first = download(dir, binding, out)
    const arrived = () => fs.readdirSync(dir).some((name) => name.startsWith('film.mp4') &&
      fs.statSync(path.join(dir, name)).size >= first_chunk)
    for (let step = 0; step < 4000 && !arrived(); step++) await Bun.sleep(5)
    first.kill('SIGKILL')
    await first.exited
    const leftover = fs.existsSync(out) ? fs.statSync(out).size : 0
    board.set_full(true)
    const second = download(dir, binding, out)
    const stdout = await new Response(second.stdout).text()
    await second.exited
    expect(JSON.parse(stdout)).toMatchObject({ code: 'video_saved', bytes: video.length, sha256 })
    expect({ leftover, out: fs.existsSync(out) && fs.readFileSync(out).equals(video) })
      .toEqual({ leftover: 0, out: true })
  } finally {
    board.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

test('downloading a video sweeps orphaned partials and keeps live ones', async () => {
  const board = await fake_board()
  board.set_full(true)
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-cli-')))
  try {
    fs.writeFileSync(path.join(dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: board.port }))
    const binding = path.join(dir, 'binding')
    fs.writeFileSync(binding, JSON.stringify({ session, owner: 'owner', token: 'a'.repeat(64) }),
      { mode: 0o600 })
    const out = path.join(dir, 'film.mp4')
    let dead = 999_000
    for (; dead < 1_000_000; dead++) {
      try {
        process.kill(dead, 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EPERM') break
      }
    }
    expect(dead).toBeLessThan(1_000_000)
    const orphan = `${out}.${dead}.partial`
    const live = `${out}.${process.pid}.partial`
    fs.writeFileSync(orphan, 'stale', { mode: 0o600 })
    fs.writeFileSync(live, 'live', { mode: 0o600 })
    const run = download(dir, binding, out)
    const stdout = await new Response(run.stdout).text()
    await run.exited
    expect(JSON.parse(stdout)).toMatchObject({ code: 'video_saved', bytes: video.length, sha256 })
    expect({ orphan: fs.existsSync(orphan), live: fs.existsSync(live) })
      .toEqual({ orphan: false, live: true })
  } finally {
    board.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

test('whiteboard-video syncs the partial before linking the final file', async () => {
  const board = await fake_board()
  board.set_full(true)
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-sync-')))
  const prior = process.env.BOARD_DATA_DIR
  const real_open = fs.promises.open
  const real_link = fs.promises.link
  let synced = false
  let synced_at_link: boolean | null = null
  try {
    fs.writeFileSync(
      path.join(dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: board.port }),
    )
    const binding = path.join(dir, 'binding')
    fs.writeFileSync(
      binding,
      JSON.stringify({ session, owner: 'owner', token: 'a'.repeat(64) }),
      { mode: 0o600 },
    )
    const out = path.join(dir, 'film.mp4')
    fs.promises.open = (async (...args: Parameters<typeof fs.promises.open>) => {
      const handle = await real_open(...args)
      if (typeof args[0] === 'string' && args[0].endsWith('.partial')) {
        const real_sync = handle.sync.bind(handle)
        const wrapped = handle as unknown as { sync: () => Promise<void> }
        wrapped.sync = async () => {
          synced = true
          await real_sync()
        }
      }
      return handle
    }) as typeof fs.promises.open
    fs.promises.link = (async (...args: Parameters<typeof fs.promises.link>) => {
      if (args[1] === out) synced_at_link = synced
      return real_link(...args)
    }) as typeof fs.promises.link
    process.env.BOARD_DATA_DIR = dir
    const { whiteboard } = await import('./whiteboard_commands')
    const outcome = await whiteboard('whiteboard-video', { binding, event, out } as never)
    expect(outcome).toMatchObject({ kind: 'success', code: 'video_saved' })
    expect(synced_at_link === true).toBe(true)
  } finally {
    fs.promises.open = real_open
    fs.promises.link = real_link
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    board.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a video saved into a folder it cannot list is reported saved', async () => {
  const board = await fake_board()
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-cli-')))
  const drop = path.join(dir, 'drop')
  fs.mkdirSync(drop, { mode: 0o700 })
  try {
    board.set_full(true)
    fs.writeFileSync(path.join(dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: board.port }))
    const binding = path.join(dir, 'binding')
    fs.writeFileSync(binding, JSON.stringify({ session, owner: 'owner', token: 'a'.repeat(64) }),
      { mode: 0o600 })
    fs.chmodSync(drop, 0o300)
    const out = path.join(drop, 'film.mp4')
    const run = download(dir, binding, out)
    const stdout = await new Response(run.stdout).text()
    await run.exited
    expect(JSON.parse(stdout)).toMatchObject({ code: 'video_saved' })
    expect(fs.readFileSync(out).equals(video)).toBe(true)
  } finally {
    fs.chmodSync(drop, 0o700)
    board.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

test('a video save to a long but legal new file name succeeds', async () => {
  const board = await fake_board()
  board.set_full(true)
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'video-long-')))
  try {
    fs.writeFileSync(path.join(dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: board.port }))
    const binding = path.join(dir, 'binding')
    fs.writeFileSync(binding, JSON.stringify({ session, owner: 'owner', token: 'a'.repeat(64) }),
      { mode: 0o600 })
    const out = path.join(dir, `${'a'.repeat(249)}.mp4`)
    const run = download(dir, binding, out)
    const stdout = await new Response(run.stdout).text()
    await run.exited
    expect(JSON.parse(stdout)).toMatchObject({ code: 'video_saved', bytes: video.length, sha256 })
    expect(fs.readFileSync(out).equals(video)).toBe(true)
  } finally {
    board.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

test('a board prompt save whose folder sync fails still reports the saved words', async () => {
  const { folder_find } = await import('./board_context')
  const { time_real } = await import('../shared/time')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { BoardRegistry } = await import('../server/board_registry')
  const { settings_route, settings_serve } = await import('../server/http_settings')
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-sync-')))
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const real = fs.fsyncSync
  settings_serve(home, async () => true)
  try {
    const made = registry.create('Trains')
    if (made.kind !== 'created') throw new Error('no board')
    const id = made.session.id
    const options = {
      registry,
      writer: true,
      unheard: false,
      who: 'test',
      on_fatal: (error: Error) => { throw error },
    }
    const ask = (text: string) => {
      const body = JSON.stringify({ text })
      const url = `http://localhost/api/board/prompt?session=${id}`
      return new Request(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
        },
        body,
      })
    }
    const first = await settings_route(
      ask('Old words.'), new URL(`http://localhost/api/board/prompt?session=${id}`), options,
    )
    expect(first.status).toBe(200)
    await first.text()
    const folder = folder_find(home, id)
    if (folder === null) throw new Error('no folder')
    const file = path.join(folder, 'AGENTS.md')
    expect(fs.readFileSync(file, 'utf8')).toBe('Old words.')
    fs.fsyncSync = ((descriptor: number) => {
      if (fs.fstatSync(descriptor).isDirectory()) {
        throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
      }
      return real(descriptor)
    }) as typeof fs.fsyncSync
    let status = 0
    try {
      const saved = await settings_route(
        ask('New words.'), new URL(`http://localhost/api/board/prompt?session=${id}`), options,
      )
      status = saved.status
      await saved.text()
    } finally {
      fs.fsyncSync = real
    }
    expect(status).toBe(200)
    expect(fs.readFileSync(file, 'utf8')).toBe('New words.')
  } finally {
    fs.fsyncSync = real
    settings_serve(null)
    registry.destroy()
    fs.rmSync(home, { recursive: true, force: true })
  }
})
