import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import type { Time, TimerHandle } from '../shared/time'
import { handshake_keep } from './handshake_keep'
import { https_name_file, type Names } from './own_name'

test('a refused https.name is logged once, not dropped in silence', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'handshake-refused-'))
  fs.writeFileSync(path.join(directory, https_name_file), '{not json\n', { mode: 0o600 })
  const lines: string[] = []
  const looks: (() => void)[] = []
  const ran = Promise.withResolvers<void>()
  const time: Time = {
    now_ms: () => 0,
    elapsed_ms: () => 0,
    order_next: () => 1,
    timeout_set: (callback) => {
      looks.push(callback)
      ran.resolve()
      return 0 as unknown as TimerHandle
    },
    timeout_clear: () => {},
  }
  const names: Names = {
    claim: async () => {
      throw new Error('not asked')
    },
    handshake: async () => {
      throw new Error('not asked')
    },
  }
  const keep = handshake_keep({
    directory,
    names,
    time,
    app: Promise.resolve({ id: 'a'.repeat(64), generation: null }),
    listen: async () => {
      throw new Error('no listener for a refused identity')
    },
    log: (line) => lines.push(line),
  })
  await ran.promise
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(keep.origin()).toBeNull()
  expect(lines).toEqual(['handshake: https.name holds damaged JSON'])
  looks[0]?.()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(lines).toEqual(['handshake: https.name holds damaged JSON'])
})

test('a failed listener open is logged and retried without dropping the address', async () => {
  const file = JSON.stringify(path.join(import.meta.dir, 'handshake_keep'))
  const child = `
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
process.on('unhandledRejection', () => {})
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'handshake-listener-'))
const identity = { name: 'a'.repeat(12) + '.yink.app', secret: 'a'.repeat(64) }
fs.writeFileSync(path.join(directory, 'https.name'), JSON.stringify(identity) + '\\n',
  { mode: 0o600 })
fs.writeFileSync(path.join(directory, 'https.door'), 'a'.repeat(26) + '.yink.app\\n',
  { mode: 0o600 })
const looks = []
const time = {
  now_ms: () => 0,
  elapsed_ms: () => 0,
  order_next: () => 1,
  timeout_set: (callback) => { looks.push(callback); return 0 },
  timeout_clear: () => {},
}
let listens = 0
const listen = async () => {
  listens += 1
  if (listens === 1) throw new Error('no loopback listener for now')
  return { hostname: '127.0.0.1', port: 4321 }
}
const names = {
  claim: async () => { throw new Error('not asked') },
  handshake: async () => { throw new Error('not asked') },
}
const { handshake_keep } = await import(pathToFileURL(${file}).href)
const lines = []
const keep = handshake_keep({
  directory, names, time, app: new Promise(() => {}), listen,
  log: (line) => lines.push(line),
})
const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}
await settle()
const first = { listens, servers: keep.servers().length, scheduled: looks.length, lines }
looks[0]?.()
await settle()
console.log(JSON.stringify({ first, listens, servers: keep.servers().length, lines }))
`
  const ran = Bun.spawnSync([process.execPath, '-e', child], { stdout: 'pipe', stderr: 'pipe' })
  const text = ran.stdout.toString().trim()
  const seen = JSON.parse(text.split('\n').at(-1) ?? '{}') as {
    first: { listens: number; servers: number; scheduled: number; lines: string[] }
    listens: number
    servers: number
  }
  expect(seen.first.listens).toBe(1)
  expect(seen.first.servers).toBe(0)
  expect(seen.first.scheduled).toBe(1)
  expect(seen.first.lines).toEqual(['handshake: no loopback listener for now'])
  expect(seen.listens).toBe(2)
  expect(seen.servers).toBe(1)
})

const stale_door_file = JSON.stringify(path.join(import.meta.dir, 'handshake_keep'))
const stale_door_virtual = JSON.stringify(
  path.join(import.meta.dir, '../simulation/virtual_time'),
)

const stale_door_child = `
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
process.on('unhandledRejection', () => {})
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'handshake-stale-'))
const identity = { name: 'k'.repeat(12) + '.yink.app', secret: 'a'.repeat(64) }
const stale = 'c'.repeat(26) + '.yink.app'
const good = 'b'.repeat(26) + '.yink.app'
fs.writeFileSync(path.join(directory, 'https.name'), JSON.stringify(identity) + '\\n',
  { mode: 0o600 })
fs.writeFileSync(path.join(directory, 'https.door'), stale + '\\n', { mode: 0o600 })
let clock = null
class FakeSocket {
  static OPEN = 1
  readyState = 0; binaryType = 'blob'; onopen = null; onmessage = null; onclose = null
  constructor(url) {
    const opens = !url.includes('c'.repeat(26))
    clock.timeout_set(() => {
      this.readyState = opens ? 1 : 3
      if (opens) this.onopen?.()
      else this.onclose?.({ code: 1006, reason: '' })
    }, 10, true)
  }
  send() {}
  close() { this.readyState = 3 }
}
globalThis.WebSocket = FakeSocket
const { handshake_keep } = await import(pathToFileURL(${stale_door_file}).href)
const { VirtualTime } = await import(pathToFileURL(${stale_door_virtual}).href)
clock = new VirtualTime()
let asked = 0
const names = {
  claim: async () => { throw new Error('not asked') },
  handshake: async () => {
    asked += 1
    if (asked === 1) throw new Error('names unreachable')
    return good
  },
}
const keep = handshake_keep({
  directory, names, time: clock,
  app: Promise.resolve({ id: 'e'.repeat(64), generation: null }),
  listen: async () => ({ hostname: '127.0.0.1', port: 4321, stop: async () => undefined }),
  log: () => {},
})
const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}
await settle()
for (let waited = 0; waited < 120_000 && keep.origin() === null; waited += 1_000) {
  clock.advance(1_000)
  await settle()
}
console.log(JSON.stringify({ origin: keep.origin(), asked }))
fs.rmSync(directory, { recursive: true, force: true })
`

test('a stale cached handshake door is asked again after its call fails', () => {
  const ran = Bun.spawnSync([process.execPath, '-e', stale_door_child], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  expect(ran.exitCode, ran.stderr.toString()).toBe(0)
  const seen = JSON.parse(ran.stdout.toString().trim().split('\n').at(-1) ?? '{}') as {
    origin: string | null
    asked: number
  }
  expect(seen.origin).toBe(`https://${'b'.repeat(26)}.yink.app`)
  expect(seen.asked).toBeGreaterThan(1)
})
