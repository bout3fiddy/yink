import { time_real } from '../shared/time'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'bun:test'
import { RTCPeerConnection } from 'werift'
import { DirectPeers, sides_said, type Ended, type LineEvent } from './direct'
import { tally_keep, tally_name, tally_read } from './direct_tally'

const made: string[] = []
const closing: (() => void)[] = []
function directory(): string {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-tally-'))
  made.push(at)
  return at
}
afterEach(() => {
  for (const close of closing.splice(0)) close()
  for (const at of made.splice(0)) fs.rmSync(at, { recursive: true, force: true })
})

test('counts are kept across restarts, each end on its own', () => {
  const at = directory()
  expect(tally_read(at).opened).toBe(0)
  const first = tally_keep(at, () => undefined)
  first('opened')
  first('no_way_between')
  const second = tally_keep(at, () => undefined)
  second('opened')
  expect(tally_read(at)).toEqual({
    opened: 2, web_only: 0, no_way_between: 1, turned_away: 0, computer_unseen: 0,
    pages_full: 0, browser_cannot: 0,
  })
})

test('a tally that cannot be read begins again; one that cannot be written is said', () => {
  const at = directory()
  fs.writeFileSync(path.join(at, tally_name), '{"opened": -4, "web_only": "many", "other": 1')
  expect(tally_read(at).opened).toBe(0)
  const odd = '{"opened": -4, "web_only": "many", "turned_away": 3}'
  fs.writeFileSync(path.join(at, tally_name), odd)
  expect(tally_read(at)).toMatchObject({ opened: 0, web_only: 0, turned_away: 3 })

  const said: string[] = []
  const keep = tally_keep(at, (line) => said.push(line))
  fs.rmSync(at, { recursive: true })
  keep('opened')
  expect(said.length).toBe(1)
  expect(said[0]).toStartWith('direct: the tally was not kept')
})

async function offer(place: string) {
  const peer = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false })
  closing.push(() => void peer.close())
  peer.createDataChannel('board')
  await peer.setLocalDescription(await peer.createOffer())
  const said = peer.localDescription!.sdp.split('\r\n')
  const lines = said.filter((line) => !line.startsWith('a=candidate:'))
  const at = lines.findIndex((line) => line.startsWith('a=mid:'))
  lines.splice(at, 0, `a=candidate:${place}`)
  return { type: 'offer', sdp: lines.join('\r\n') }
}

test('a meeting that never opens is counted once, by why; stopping counts none', async () => {
  let now_ms = 1_000_000
  const ended: Ended[] = []
  const said: string[] = []
  const peers = new DirectPeers({
    time: { ...time_real, elapsed_ms: () => now_ms },
    log: (line) => said.push(line),
    paired: () => true,
    stun: [],
    tallied: (how) => ended.push(how),
  })
  closing.push(() => peers.stop())
  const device = 'ab'.repeat(32)
  const local = 'http://127.0.0.1:1'
  const origin = 'https://a2b3c4d5e6f7g8h9j2k3m4n5p6.tldraw-sync.com'

  const outside = '1 1 udp 1694498815 192.0.2.7 50000 typ srflx raddr 0.0.0.0 rport 0'
  expect(await peers.meet(device, local, origin, await offer(outside))).not.toBeNull()
  const inside = '1 1 udp 2122260223 192.0.2.8 50000 typ host'
  expect(await peers.meet(device, local, origin, await offer(inside))).not.toBeNull()
  expect(ended).toEqual([])

  now_ms += 60_000
  peers.sweep()
  peers.sweep()
  expect(ended).toEqual(['no_way_between', 'web_only'])
  const unopened = said.filter((line) => line.startsWith('direct: a meeting did not open'))
  const mac = 'mac h\\d+ s\\d+ o\\d+ v6 \\d+'
  const head = 'direct: a meeting did not open \\('
  expect(unopened).toHaveLength(2)
  const between = `no_way_between; page h0 s1 o0 v6 0 late 0; ${mac}`
  expect(unopened[0]).toMatch(new RegExp(`^${head}${between}\\)$`))
  expect(unopened[1]).toMatch(new RegExp(`^${head}web_only; page h1 s0 o0 v6 0 late 0; ${mac}\\)$`))
  expect(unopened.join(' ')).not.toContain('192.0.2')

  expect(await peers.meet(device, local, origin, await offer(inside))).not.toBeNull()
  peers.stop()
  expect(ended.length).toBe(2)
})

test('what a page saw of a meeting is kept when it is counts, and only then', () => {
  const told: LineEvent[] = []
  const peers = new DirectPeers({
    time: { ...time_real, elapsed_ms: () => 1_000_000 },
    log: () => undefined,
    paired: () => true,
    stun: [],
    told: (event) => told.push(event),
  })
  closing.push(() => peers.stop())
  const device = 'cd'.repeat(32)
  const counts = 'mine hnm=1 sv6=1; theirs 12; pairs 9 fail; sent 40 got 0 heard 0; online 1'

  peers.saw(device, counts)
  for (const other of ['mine hv4=1 at 192.168.1.4', 'mine <b>', 'a'.repeat(121), '', 7, null]) {
    peers.saw(device, other)
  }
  expect(told).toEqual([{ device, what: 'saw', why: counts }])

  void peers.stop()
  peers.saw(device, counts)
  expect(told).toHaveLength(1)
})

test('each side is said by kind and family alone', () => {
  const host = { kind: 'host', v6: false } as const
  const seen = { kind: 'outside', v6: true } as const
  expect(sides_said([host, host, seen], [host], 2)).toBe(
    'page h2 s1 o0 v6 1 late 2; mac h1 s0 o0 v6 0',
  )
  expect(sides_said([], [], 0)).toBe('page h0 s0 o0 v6 0 late 0; mac h0 s0 o0 v6 0')
})

test('the first retained failure dates recovery, including retries and handshake delays', () => {
  const events: LineEvent[] = []
  const device = 'de'.repeat(32)
  const peers = new DirectPeers({
    time: time_real, log: () => undefined, paired: () => true,
    told: (event) => events.push(event),
  })
  closing.push(() => peers.stop())
  const first = {
    start: 2000, ms: 8000, dev: 'ipad', stage: 'handshake', why: 'unmet',
    status: 0, meeting: '', sent: null, got: null, heard: null,
  } as const
  const next = {
    ...first, start: 11000, stage: 'checks', why: 'turned_away',
    status: 200, meeting: 'abcdef00', sent: 3, got: 0,
  } as const
  const up = {
    ...first, start: 25000, ms: 1200, status: 200, stage: 'open', why: 'open',
  } as const
  expect(peers.history(device, [next, first], up)).toBe(true)
  expect(events.at(-1)).toMatchObject({ failures: 2, recovery_ms: 24200, attempt: up })
  expect(events[0]?.attempt).toEqual(next)
  expect(peers.history(device, [], up)).toBe(true)
  expect(events.at(-1)).toEqual({ device, what: 'device', attempt: up })
})

test('a tally behind a link is not read, and a link is never written through', () => {
  const at = directory()
  const outside = path.join(at, 'outside.json')
  fs.writeFileSync(outside, '{"opened": 7}')
  fs.symlinkSync(outside, path.join(at, tally_name))
  expect(tally_read(at)).toEqual({
    opened: 0, web_only: 0, no_way_between: 0, turned_away: 0, computer_unseen: 0,
    pages_full: 0, browser_cannot: 0,
  })
  tally_keep(at, () => undefined)('opened')
  expect(fs.readFileSync(outside, 'utf8')).toBe('{"opened": 7}')
  expect(fs.lstatSync(path.join(at, tally_name)).isSymbolicLink()).toBe(false)
  expect(tally_read(at).opened).toBe(1)
})

test('a tally under a linked data folder is not read or written outside', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-linked-data-'))
  try {
    const outside = path.join(root, 'outside')
    const data = path.join(root, 'data')
    fs.mkdirSync(outside)
    const kept = '{"opened": 7}\n'
    const file = path.join(outside, tally_name)
    fs.writeFileSync(file, kept)
    fs.symlinkSync(outside, data)

    expect(tally_read(data).opened).toBe(0)
    tally_keep(data, () => undefined)('opened')
    expect(fs.readFileSync(file, 'utf8')).toBe(kept)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('reading and keeping the tally sweeps dead working copies, not live ones', () => {
  const at = directory()
  let dead = 0
  for (let pid = 999_000; pid < 1_000_000; pid += 1) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') {
        dead = pid
        break
      }
    }
  }
  expect(dead).toBeGreaterThan(0)
  const held = path.join(at, tally_name)
  const orphan = `${held}.${dead}.tmp`
  const live = `${held}.${process.ppid}.tmp`
  fs.writeFileSync(held, '{"opened": 2}', { mode: 0o600 })
  fs.writeFileSync(orphan, '{"opened": 2}', { mode: 0o600 })
  fs.writeFileSync(live, '{"opened": 2}', { mode: 0o600 })
  expect(tally_read(at).opened).toBe(2)
  expect(fs.existsSync(orphan)).toBe(false)
  expect(fs.existsSync(live)).toBe(true)

  const keep = tally_keep(at, () => undefined)
  fs.writeFileSync(orphan, '{"opened": 2}', { mode: 0o600 })
  keep('opened')
  expect(fs.existsSync(orphan)).toBe(false)
  expect(fs.existsSync(live)).toBe(true)
  expect(tally_read(at).opened).toBe(3)
})

test('a deleted board folder and its notes stay gone after a power cut', async () => {
  const { Clock } = await import('../simulation/outside/clock')
  const { Files } = await import('../simulation/outside/files')
  const { FilesApi } = await import('../simulation/outside/files_api')
  const { folder_remove } = await import('../cli/board_context')
  const now_ms = 1_000_000
  const uid = process.getuid?.() ?? 501
  const files = new Files(() => now_ms, uid)
  const caller = {
    uid,
    gone: false,
    umask: 0o022,
    cwd: '/',
    check: () => {},
    changing: () => {},
    changed: () => {},
    output: () => {},
  }
  const owner = { gone: false, enter: (run: () => void) => run() }
  const api = new FilesApi(files, caller, new Clock(now_ms), () => 'abc', () => 0, owner)
  const sim = api.api as Record<string, unknown>
  const real = fs as unknown as Record<string, unknown>
  const calls = [
    'readFileSync', 'statSync', 'writeFileSync', 'rmSync', 'openSync', 'closeSync',
    'fsyncSync', 'renameSync', 'mkdirSync', 'fstatSync', 'readSync', 'existsSync', 'lstatSync',
    'unlinkSync', 'readdirSync', 'chmodSync', 'realpathSync', 'rmdirSync',
  ]
  const held = new Map<string, unknown>()
  for (const name of calls) {
    if (typeof real[name] === 'function') held.set(name, real[name])
    if (typeof sim[name] === 'function') real[name] = sim[name]
  }
  const home = '/home/person/tldraw-sync'
  const session = 'acc4ecca1f00000c'
  const folder = `${home}/boards/Mechanics (${session})`
  try {
    files.make_folder(`${home}/boards`, 0o700, uid)
    files.make_folder(folder, 0o700, uid)
    files.make_file(`${folder}/AGENTS.md`, '# Mechanics\n\nAbout: \n', 0o600, uid)
    files.make_file(`${folder}/brief.md`, 'The board now.\n', 0o600, uid)
    expect(folder_remove(home, session)).toBe(true)
    files.power_cut(() => 0)
    expect(fs.existsSync(folder)).toBe(false)
    expect(fs.existsSync(`${folder}/AGENTS.md`)).toBe(false)
    expect(fs.existsSync(`${folder}/brief.md`)).toBe(false)
  } finally {
    for (const [name, call] of held) real[name] = call
  }
})

test('a saved voice recording survives a power cut', async () => {
  const { createHash } = await import('node:crypto')
  const http = (await import('node:http')).default
  const { Clock } = await import('../simulation/outside/clock')
  const { Files } = await import('../simulation/outside/files')
  const { FilesApi } = await import('../simulation/outside/files_api')
  const { whiteboard } = await import('../cli/whiteboard_commands')
  const session = '0123456789abcdef', event_id = '01890f3c-8b1a-7def-8000-000000000001'
  const audio = new TextEncoder().encode('recorded sound')
  const digest = createHash('sha256').update(audio).digest('hex')
  const status = { app: 'tldraw-sync', pid: process.pid, port: 0, session, native_only: true }
  const server = http.createServer((req, res) => {
    if (new URL(req.url!, 'http://127.0.0.1').pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(status))
      return
    }
    res.writeHead(200, { 'content-type': 'audio/webm', 'content-length': String(audio.length),
      'x-voice-sha256': digest })
    res.end(audio)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  status.port = (server.address() as { port: number }).port
  closing.push(() => void server.close())
  const old_data = process.env.BOARD_DATA_DIR
  try {
    const now_ms = 1_000_000
    const uid = process.getuid?.() ?? 501
    const files = new Files(() => now_ms, uid)
    const idle = () => {}
    const caller = { uid, gone: false, umask: 0o022, cwd: '/', check: idle, changing: idle,
      changed: idle, output: idle }
    const owner = { gone: false, enter: (run: () => void) => run() }
    const api = new FilesApi(files, caller, new Clock(now_ms), () => 'abc', () => 0, owner)
    const sim = api.api as Record<string, unknown>
    const real = fs as unknown as Record<string, unknown>
    const calls = ['readFileSync', 'statSync', 'writeFileSync', 'rmSync', 'openSync', 'closeSync',
      'fsyncSync', 'renameSync', 'mkdirSync', 'fstatSync', 'readSync', 'existsSync', 'lstatSync',
      'unlinkSync', 'readdirSync', 'chmodSync', 'realpathSync']
    const held = new Map<string, unknown>()
    for (const name of calls) {
      if (typeof real[name] === 'function') held.set(name, real[name])
      if (typeof sim[name] === 'function') real[name] = sim[name]
    }
    try {
      const data = '/home/person/data'
      const binding = '/home/person/board/binding.json'
      const out = '/home/person/out/voice.webm'
      const state = JSON.stringify({ pid: process.pid, port: status.port })
      files.make_file(`${data}/server.json`, state)
      const kept = JSON.stringify({ session, owner: 'agent', token: 'a'.repeat(64) })
      files.make_folder('/home/person/board', 0o700, uid)
      files.make_file(binding, kept, 0o600, uid)
      files.make_folder('/home/person/out', 0o700, uid)
      process.env.BOARD_DATA_DIR = data
      const ask = { binding, out, event: event_id } as unknown as Parameters<typeof whiteboard>[1]
      const outcome = await whiteboard('whiteboard-voice', ask)
      expect(outcome).toMatchObject({ kind: 'success', code: 'voice_saved' })
      files.power_cut(() => 0)
      expect(fs.existsSync(out)).toBe(true)
      expect(fs.readFileSync(out).equals(Buffer.from(audio))).toBe(true)
    } finally {
      for (const [name, call] of held) real[name] = call
    }
  } finally {
    if (old_data === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = old_data
  }
})

test('a tally kept stands after a power cut', async () => {
  const { Clock } = await import('../simulation/outside/clock')
  const { Files } = await import('../simulation/outside/files')
  const { FilesApi } = await import('../simulation/outside/files_api')
  const now_ms = 1_000_000
  const uid = process.getuid?.() ?? 501
  const files = new Files(() => now_ms, uid)
  const caller = {
    uid,
    gone: false,
    umask: 0o022,
    cwd: '/',
    check: () => {},
    changing: () => {},
    changed: () => {},
    output: () => {},
  }
  const owner = { gone: false, enter: (run: () => void) => run() }
  const api = new FilesApi(files, caller, new Clock(now_ms), () => 'abc', () => 0, owner)
  const sim = api.api as Record<string, unknown>
  const real = fs as unknown as Record<string, unknown>
  const calls = ['readFileSync', 'statSync', 'writeFileSync', 'rmSync', 'openSync', 'closeSync',
    'fsyncSync', 'renameSync', 'mkdirSync', 'fstatSync', 'readSync', 'existsSync', 'lstatSync',
    'unlinkSync', 'readdirSync']
  const held = new Map<string, unknown>()
  for (const name of calls) {
    if (typeof real[name] === 'function') held.set(name, real[name])
    if (typeof sim[name] === 'function') real[name] = sim[name]
  }
  const directory = '/home/person/board'
  try {
    files.make_folder(directory, 0o700, uid)
    files.make_file(`${directory}/${tally_name}`, '{"opened": 2, "web_only": 1}\n', 0o600, uid)
    const keep = tally_keep(directory, () => undefined)
    keep('opened')
    files.power_cut(() => 0)
    expect(tally_read(directory).opened).toBe(3)
  } finally {
    for (const [name, call] of held) real[name] = call
  }
})
