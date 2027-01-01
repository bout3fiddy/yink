import { expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import { path_status } from '../shared/constants'
import { whiteboard_path } from '../shared/whiteboard'
import { Clock } from '../simulation/outside/clock'
import { Files } from '../simulation/outside/files'
import { FilesApi, type Caller } from '../simulation/outside/files_api'
import type { Options } from './commands'
import { download_take } from './whiteboard_take'

const session = '0123456789abcdef'
const take = '00000000-0003-7aaa-8000-000000000003'
const content = JSON.stringify({ id: take, seconds: 2, phrases: [], shapes: [] })
const calls = [
  'readFileSync', 'statSync', 'writeFileSync', 'rmSync', 'openSync', 'closeSync', 'fsyncSync',
  'renameSync', 'linkSync', 'mkdirSync', 'fstatSync', 'readSync', 'existsSync', 'lstatSync',
  'unlinkSync', 'readdirSync', 'realpathSync',
]

async function board_start() {
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === path_status) {
      res.end(JSON.stringify({ app: 'tldraw-sync', pid: process.pid, port, session }))
      return
    }
    if (
      url.pathname === `${whiteboard_path}take/read` &&
      url.searchParams.get('session') === session &&
      url.searchParams.get('take') === take
    ) {
      res.end(content)
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  return { server, port }
}

async function take_after_power_cut(cut: boolean) {
  const { server, port } = await board_start()
  const uid = process.getuid?.() ?? 501
  const now_ms = 1_000_000
  const files = new Files(() => now_ms, uid)
  const caller: Caller = {
    uid, gone: false, umask: 0o022, cwd: '/', check: () => {}, changing: () => {},
    changed: () => {}, output: () => {},
  }
  const owner = { gone: false, enter: (run: () => void) => run() }
  const api = new FilesApi(files, caller, new Clock(now_ms), () => 'abc', () => 0, owner)
  const sim = api.api as Record<string, unknown>
  const real = fs as unknown as Record<string, unknown>
  const held = new Map<string, unknown>()
  const home = '/home/person'
  const data = `${home}/data`
  const out = `${home}/out/take.json`
  const prior = process.env.BOARD_DATA_DIR
  try {
    for (const folder of ['/home', home, data, `${home}/out`]) {
      files.make_folder(folder, 0o700, uid)
    }
    files.make_file(`${data}/server.json`, JSON.stringify({ pid: process.pid, port }), 0o600, uid)
    files.shut_down()
    for (const name of calls) {
      if (typeof real[name] === 'function') held.set(name, real[name])
      if (typeof sim[name] === 'function') real[name] = sim[name]
    }
    process.env.BOARD_DATA_DIR = data
    await download_take(
      { session, owner: 'm-1', token: 'a'.repeat(64) },
      { take, out } as unknown as Options,
    )
    if (cut) files.power_cut((bound) => (bound >= 2 ? 2 : 0))
    try {
      return Buffer.from((sim.readFileSync as (at: string) => Uint8Array)(out)).toString('utf8')
    } catch {
      return null
    }
  } finally {
    for (const [name, call] of held) real[name] = call
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    server.close()
  }
}

test('whiteboard-take leaves no empty take file after a power cut', async () => {
  expect(await take_after_power_cut(false)).toBe(content)
  expect(await take_after_power_cut(true)).toBe(content)
})

test('a take save to a long but legal new file name succeeds', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { server, port } = await board_start()
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'take-long-')))
  const data = path.join(base, 'data')
  const prior = process.env.BOARD_DATA_DIR
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    process.env.BOARD_DATA_DIR = data
    const out = path.join(base, `${'a'.repeat(249)}.json`)
    const saved = await download_take(
      { session, owner: 'm-1', token: 'a'.repeat(64) },
      { take, out } as unknown as Options,
    )
    expect(saved).toMatchObject({ kind: 'success', code: 'take_saved' })
    expect(fs.readFileSync(out, 'utf8')).toBe(content)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

function dead_process_id(): number {
  for (let pid = 999_000; pid < 1_000_000; pid += 1) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return pid
    }
  }
  throw new Error('no dead process id was found')
}

test('saving a take sweeps dead working copies beside the output', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { server, port } = await board_start()
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'take-sweep-')))
  const data = path.join(base, 'data')
  const prior = process.env.BOARD_DATA_DIR
  const keeper = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
  })
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    process.env.BOARD_DATA_DIR = data
    const dead = dead_process_id()
    const out = path.join(base, 'take.json')
    const fallen = `${out}.${dead}.partial`
    const long = path.join(base, `${'a'.repeat(249)}.json`)
    fs.writeFileSync(fallen, 'old take', { mode: 0o600 })
    fs.writeFileSync(path.join(base, `other.json.${dead}.partial`), 'foreign', { mode: 0o600 })
    fs.writeFileSync(`${out}.bak`, 'backup', { mode: 0o600 })
    const saved = await download_take(
      { session, owner: 'm-1', token: 'a'.repeat(64) },
      { take, out } as unknown as Options,
    )
    expect(saved).toMatchObject({ kind: 'success', code: 'take_saved' })
    expect(fs.readFileSync(out, 'utf8')).toBe(content)
    expect(fs.existsSync(fallen)).toBe(false)
    expect(fs.existsSync(path.join(base, `other.json.${dead}.partial`))).toBe(true)
    expect(fs.existsSync(`${out}.bak`)).toBe(true)

    fs.writeFileSync(path.join(base, `.yink-${dead}.partial`), 'old take', { mode: 0o600 })
    fs.writeFileSync(path.join(base, `.yink-${keeper.pid}.partial`), 'live', { mode: 0o600 })
    const saved_long = await download_take(
      { session, owner: 'm-1', token: 'a'.repeat(64) },
      { take, out: long } as unknown as Options,
    )
    expect(saved_long).toMatchObject({ kind: 'success', code: 'take_saved' })
    expect(fs.readFileSync(long, 'utf8')).toBe(content)
    expect(fs.existsSync(path.join(base, `.yink-${dead}.partial`))).toBe(false)
    expect(fs.existsSync(path.join(base, `.yink-${keeper.pid}.partial`))).toBe(true)
  } finally {
    keeper.kill()
    await keeper.exited
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})
