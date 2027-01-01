import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'bun:test'
import { direct_log_keep, direct_log_name, direct_log_records_max } from './direct_log'

const made: string[] = []
function directory(): string {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-log-'))
  made.push(at)
  return at
}
afterEach(() => {
  for (const at of made.splice(0)) fs.rmSync(at, { recursive: true, force: true })
})

const records = (at: string) =>
  fs
    .readFileSync(path.join(at, direct_log_name), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>)

const device = 'a'.repeat(64)

test('each line is written with its time, and a restart adds to what was there', () => {
  const at = directory()
  let now = Date.UTC(2026, 0, 2, 3, 4, 5)
  const keep = direct_log_keep(at, () => now, () => undefined)
  now += 1000
  keep({ device, what: 'opened' })
  now += 60_000
  keep({ device, what: 'closed', why: 'silent', lasted_ms: 60_000 })
  direct_log_keep(at, () => now, () => undefined)({ device: 'b'.repeat(64), what: 'opened' })

  const said = records(at)
  expect(said.map((one) => one.what)).toEqual(['started', 'opened', 'closed', 'started', 'opened'])
  expect(said[1]!.at).toBe('2026-01-02T03:04:06.000Z')
  expect(said[2]).toMatchObject({ why: 'silent', lasted_ms: 60_000 })
  expect(said[1]!.device).toBe(said[2]!.device)
  expect(said[4]!.device).not.toBe(said[1]!.device)
  expect(JSON.stringify(said)).not.toContain(device.slice(0, 12))
  expect(fs.statSync(path.join(at, direct_log_name)).mode & 0o077).toBe(0)
})

test('the oldest records go, and the newest stay', () => {
  const at = directory()
  const keep = direct_log_keep(at, () => 0, () => undefined)
  const all = 2 * direct_log_records_max + 5
  for (let n = 0; n < all; n++) keep({ device, what: 'closed', lasted_ms: n })
  const said = records(at)
  expect(said.length).toBeLessThan(2 * direct_log_records_max)
  expect(said.length).toBeGreaterThanOrEqual(direct_log_records_max)
  expect(said.at(-1)!.lasted_ms).toBe(all - 1)
})

test('a reason however long or odd is one short line', () => {
  const at = directory()
  const keep = direct_log_keep(at, () => 0, () => undefined)
  keep({ device, what: 'closed', why: '\u0001'.repeat(5000) })
  expect(records(at)).toHaveLength(2)
  expect(String(records(at)[1]!.why)).toHaveLength(120)
})

test('a log that cannot be written is said once, and stops nothing', () => {
  const said: string[] = []
  const keep = direct_log_keep(path.join(directory(), 'gone'), () => 0, (line) => said.push(line))
  keep({ device, what: 'opened' })
  expect(said).toHaveLength(1)
  expect(said[0]).toStartWith('direct: the log was not kept')
})

test('history expires by observation time, across restarts and while the Mac is idle', () => {
  const at = directory()
  const day = 86_400_000
  let now = Date.UTC(2026, 0, 1)
  const keep = direct_log_keep(at, () => now, () => undefined)
  const start = now
  now += 13 * day
  keep({
    device, what: 'device',
    attempt: {
      start, ms: 10, stage: 'checks', why: 'turned_away', meeting: 'deafbeef',
      status: 200, dev: 'ipad', sent: 2, heard: 0, got: 0,
    },
  })
  keep({ device, what: 'opened' })
  expect(records(at)).toHaveLength(3)
  now += day
  keep.prune()
  expect(records(at).map((one) => one.what)).toEqual(['opened'])
  now += 14 * day
  direct_log_keep(at, () => now, () => undefined)
  expect(records(at).map((one) => one.what)).toEqual(['started'])
})

test('a link at the log name is not read or written through', () => {
  const at = directory()
  const outside = directory()
  const kept = `${JSON.stringify({ at: new Date(0).toISOString(), what: 'opened' })}\n`
  const target = path.join(outside, 'kept.jsonl')
  fs.writeFileSync(target, kept, { mode: 0o600 })
  fs.symlinkSync(target, path.join(at, direct_log_name))
  direct_log_keep(at, () => 0, () => undefined)
  expect(fs.readFileSync(target, 'utf8')).toBe(kept)

  fs.unlinkSync(path.join(at, direct_log_name))
  const linked = path.join(outside, 'linked.jsonl')
  fs.writeFileSync(linked, kept, { mode: 0o600 })
  fs.linkSync(linked, path.join(at, direct_log_name))
  direct_log_keep(at, () => 0, () => undefined)
  expect(fs.readFileSync(linked, 'utf8')).toBe(kept)
})

test('a linked data folder is not read or written through', () => {
  const root = directory()
  const outside = directory()
  const data = path.join(root, 'data')
  const kept = `${JSON.stringify({ at: new Date(0).toISOString(), what: 'opened' })}\n`
  const file = path.join(outside, direct_log_name)
  fs.writeFileSync(file, kept, { mode: 0o600 })
  fs.symlinkSync(outside, data, 'dir')
  direct_log_keep(data, () => 0, () => undefined)
  expect(fs.readFileSync(file, 'utf8')).toBe(kept)
})

test('a rotated log sweeps dead working copies beside it', () => {
  const at = directory()
  const now = 1_900_000_000_000
  const record = (at: number) =>
    `${JSON.stringify({ at: new Date(at).toISOString(), what: 'saw' })}\n`
  const old = record(now - 20 * 86_400_000)
  const fresh = record(now - 60_000)
  const file = path.join(at, direct_log_name)
  fs.writeFileSync(file, old + fresh, { mode: 0o600 })
  let pid = 999_000
  for (;; pid += 1) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') break
    }
  }
  const orphan = `${file}.${pid}.tmp`
  fs.writeFileSync(orphan, old, { mode: 0o600 })
  const keep = direct_log_keep(at, () => now, () => undefined)
  expect(keep({ device: 'ab'.repeat(32), what: 'saw' })).toBe(true)
  const kept = fs.readFileSync(file, 'utf8')
  expect(kept).toContain(fresh)
  expect(kept).not.toContain(old)
  expect(fs.existsSync(orphan)).toBe(false)
})

test('a closed line in the direct log stands after a power cut', async () => {
  const { Clock } = await import('../simulation/outside/clock')
  const { Files } = await import('../simulation/outside/files')
  const { FilesApi } = await import('../simulation/outside/files_api')
  const now_ms = 1_900_000_000_000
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
    'unlinkSync', 'readdirSync', 'chmodSync', 'realpathSync', 'writeSync']
  const held = new Map<string, unknown>()
  for (const name of calls) {
    if (typeof real[name] === 'function') held.set(name, real[name])
    if (typeof sim[name] === 'function') real[name] = sim[name]
  }
  const directory = '/home/person/data'
  const file = `${directory}/${direct_log_name}`
  try {
    files.make_folder(directory, 0o700, uid)
    const opened = { at: new Date(now_ms - 1000).toISOString(), what: 'opened' }
    files.make_file(file, `${JSON.stringify(opened)}\n`, 0o600, uid)
    const keep = direct_log_keep(directory, () => now_ms, () => undefined)
    keep({ device, what: 'closed', why: 'silent', lasted_ms: 1000 })
    files.power_cut(() => 0)
    const said = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(said.some((one) => one.what === 'closed' && one.why === 'silent')).toBe(true)
  } finally {
    for (const [name, call] of held) real[name] = call
  }
})

test('opening the log sweeps a dead writer working copy', () => {
  const at = directory()
  const file = path.join(at, direct_log_name)
  let pid = 4_000_000
  for (;; pid += 1) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') break
    }
  }
  const orphan = `${file}.${pid}.tmp`
  const live = `${file}.${process.pid}.tmp`
  const other = path.join(at, `other.json.${pid}.tmp`)
  for (const one of [orphan, live, other]) {
    fs.writeFileSync(one, '{"at":"2026-01-01T00:00:00.000Z","what":"saw"}\n', { mode: 0o600 })
  }
  const keep = direct_log_keep(at, () => Date.now(), () => undefined)
  keep({ device, what: 'saw' })
  expect(fs.readFileSync(file, 'utf8')).toContain('"what":"saw"')
  expect(fs.existsSync(live)).toBe(true)
  expect(fs.existsSync(other)).toBe(true)
  expect(fs.existsSync(orphan)).toBe(false)
})

test('a short write keeps the whole record in the log', () => {
  const at = directory()
  const real = fs as unknown as Record<string, unknown>
  const raw = fs.writeSync.bind(fs) as (...args: unknown[]) => number
  let cut = true
  real.writeSync = ((...args: unknown[]) => {
    const [fd, data, ...rest] = args
    if (cut && typeof data === 'string' && rest.length === 0) {
      cut = false
      return raw(fd, data.slice(0, 2))
    }
    return raw(fd, data, ...rest)
  }) as typeof fs.writeSync
  try {
    direct_log_keep(at, () => 0, () => undefined)
  } finally {
    real.writeSync = raw
  }
  const text = fs.readFileSync(path.join(at, direct_log_name), 'utf8')
  let parsed: { what?: string } | null = null
  try {
    parsed = JSON.parse(text) as { what?: string }
  } catch {
    parsed = null
  }
  expect(parsed?.what).toBe('started')
})
