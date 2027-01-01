import { expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { Clock } from '../simulation/outside/clock'
import { Files } from '../simulation/outside/files'
import { FilesApi, type Caller } from '../simulation/outside/files_api'
import { sleep_file, sleep_read, sleep_write, sleepers, type SleepRecord } from './agent_sleep'

test('an agent asleep is still on the board after a power cut', () => {
  const now_ms = 1_000_000
  const uid = process.getuid?.() ?? 501
  const files = new Files(() => now_ms, uid)
  const caller: Caller = {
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
  const directory = '/home/person/agents'
  const session = 'a'.repeat(16)
  const binding = `${directory}/${session}-${crypto.randomUUID()}.binding`
  const asleep: SleepRecord = {
    session,
    member: `m-${session}-1`,
    agent: 'Claude',
    model: 'fable',
    effort: 'high',
    resume: crypto.randomUUID(),
    last_active_ms: 1,
  }
  try {
    files.make_folder(directory, 0o700, uid)
    files.make_file(binding, '{}', 0o600, uid)
    sleep_write(binding, asleep)
    expect(sleep_read(sleep_file(binding))).toEqual(asleep)
    files.power_cut((bound) => (bound > 2 ? bound - 1 : 0))
    expect(sleepers(directory, session).size).toBe(1)
  } finally {
    for (const [name, call] of held) real[name] = call
  }
})


test('the sleep sweep and claim keep only private single-name regular records', async () => {
  const path = await import('node:path')
  const os = await import('node:os')
  const { sleep_claim, sleepers_sweep } = await import('./agent_sleep')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-read-')))
  const directory = path.join(root, 'agents')
  const outside = path.join(root, 'outside')
  const session = 'a'.repeat(16)
  const name = () => path.join(directory, `${session}-${crypto.randomUUID()}.sleep`)

  try {
    fs.mkdirSync(directory, { mode: 0o700 })
    fs.mkdirSync(outside, { mode: 0o700 })
    const binding = path.join(directory, `${session}-${crypto.randomUUID()}.binding`)
    const kept: SleepRecord = { session, member: `m-${session}-1`, agent: 'Claude',
      resume: crypto.randomUUID(), last_active_ms: 1 }
    sleep_write(binding, kept)
    const file = sleep_file(binding)
    expect(sleep_read(file)).toEqual(kept)

    const target = path.join(outside, 'record.json')
    fs.writeFileSync(target, JSON.stringify(kept), { mode: 0o600 })
    const linked = name()
    fs.symlinkSync(target, linked)
    const open = name()
    fs.writeFileSync(open, JSON.stringify(kept), { mode: 0o644 })
    const named = name()
    fs.writeFileSync(named, JSON.stringify(kept), { mode: 0o600 })
    const hard = name()
    fs.linkSync(named, hard)
    const pipe = name()
    Bun.spawnSync(['mkfifo', pipe])

    const seen: string[] = []
    sleepers_sweep(directory, (swept) => { seen.push(swept) })
    expect(seen).toEqual([file])
    expect(sleep_claim(linked)).toBeNull()
    expect(sleep_claim(open)).toBeNull()
    expect(sleep_claim(hard)).toBeNull()
    expect(sleep_claim(pipe)).toBeNull()
    fs.rmSync(named, { force: true })

    const locked = name()
    fs.writeFileSync(locked, JSON.stringify(kept), { mode: 0o600 })
    fs.chmodSync(locked, 0o000)
    const after: string[] = []
    sleepers_sweep(directory, (swept) => { after.push(swept) }, undefined, undefined, (bad) => {
      if (bad === locked) throw Error('an unreadable record is dropped')
    })
    expect(after).toEqual([file])
    expect(fs.existsSync(locked)).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a dead binding removes the drawer port working copies', async () => {
  const path = await import('node:path')
  const os = await import('node:os')
  const { binding_drop } = await import('./agent_sleep')
  const { port_file } = await import('../cli/drawer_port')
  const dead = (() => {
    for (let pid = 900_000; pid < 1_000_000; pid += 1) {
      try {
        process.kill(pid, 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EPERM') return pid
      }
    }
    throw Error('no dead process id was found')
  })()
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-drop-'))
  try {
    const session = '0123456789abcdef'
    const binding = path.join(folder, `${session}-${crypto.randomUUID()}.binding`)
    const drawer = port_file(binding)
    const orphan = `${drawer}.${dead}.tmp`
    fs.writeFileSync(binding, '{}', { mode: 0o600 })
    fs.writeFileSync(drawer, '{"port":4567,"token":"5f6', { mode: 0o600 })
    fs.writeFileSync(orphan, '{"port":4568,"token":"0f3', { mode: 0o600 })
    binding_drop(binding)
    expect(fs.existsSync(binding)).toBe(false)
    expect(fs.existsSync(drawer)).toBe(false)
    expect(fs.existsSync(orphan)).toBe(false)
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

async function sleep_file_gone_after_cut(use: (file: string) => void): Promise<boolean> {
  const { Clock } = await import('../simulation/outside/clock')
  const { Files } = await import('../simulation/outside/files')
  const { FilesApi } = await import('../simulation/outside/files_api')
  const now_ms = 1_000_000
  const uid = process.getuid?.() ?? 501
  const files = new Files(() => now_ms, uid)
  const caller = {
    uid, gone: false, umask: 0o022, cwd: '/', check: () => {}, changing: () => {},
    changed: () => {}, output: () => {},
  }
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
  const directory = '/home/person/agents'
  const session = 'a'.repeat(16)
  const file = `${directory}/${session}-${crypto.randomUUID()}.sleep`
  const record: SleepRecord = {
    session, member: `m-${session}-1`, agent: 'Claude', model: 'fable', effort: 'high',
    resume: crypto.randomUUID(), last_active_ms: 1,
  }
  try {
    files.make_folder(directory, 0o700, uid)
    files.make_file(file, JSON.stringify(record), 0o600, uid)
    use(file)
    files.power_cut(() => 0)
    return files.read(file) === null
  } finally {
    for (const [name, call] of held) real[name] = call
  }
}

test('claimed and dropped sleep records stay gone after an abrupt stop', async () => {
  const { sleep_claim, sleep_drop } = await import('./agent_sleep')
  expect(await sleep_file_gone_after_cut((file) => {
    expect(sleep_claim(file)).not.toBeNull()
  })).toBe(true)
  expect(await sleep_file_gone_after_cut((file) => {
    sleep_drop(file)
  })).toBe(true)
})

test('a failed folder sync after claiming a sleep record still returns it', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { sleep_claim } = await import('./agent_sleep')
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sleep-claim-sync-'))
  const session = 'a'.repeat(16)
  const record: SleepRecord = {
    session, member: `m-${session}-1`, agent: 'Claude', resume: crypto.randomUUID(),
    last_active_ms: 1,
  }
  const binding = path.join(directory, `${session}-${crypto.randomUUID()}.binding`)
  try {
    sleep_write(binding, record)
    const file = sleep_file(binding)
    const real = fs.fsyncSync
    let failed = false
    fs.fsyncSync = ((fd: number) => {
      if (!failed && fs.fstatSync(fd).isDirectory()) {
        failed = true
        throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
      }
      return real(fd)
    }) as typeof real
    try {
      const claimed: (SleepRecord | null)[] = []
      expect(() => claimed.push(sleep_claim(file))).not.toThrow()
      expect(claimed).toEqual([record])
      expect(fs.existsSync(file)).toBe(false)
    } finally {
      fs.fsyncSync = real
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a folder sync that stays failing still keeps the sleep record outcome', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { sleep_claim } = await import('./agent_sleep')
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sleep-folder-sync-'))
  const session = 'a'.repeat(16)
  const record: SleepRecord = {
    session, member: `m-${session}-1`, agent: 'Claude', resume: crypto.randomUUID(),
    last_active_ms: 1,
  }
  const binding = path.join(directory, `${session}-${crypto.randomUUID()}.binding`)
  const file = sleep_file(binding)
  sleep_write(binding, record)
  const real = fs.fsyncSync
  fs.fsyncSync = ((fd: number) => {
    if (fs.fstatSync(fd).isDirectory()) {
      throw Object.assign(new Error('storage failing'), { code: 'EIO' })
    }
    return real(fd)
  }) as typeof real
  try {
    const claimed: (SleepRecord | null)[] = []
    expect(() => claimed.push(sleep_claim(file))).not.toThrow()
    expect(claimed).toEqual([record])
    expect(fs.existsSync(file)).toBe(false)
  } finally {
    fs.fsyncSync = real
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('reading a sleep record sweeps its dead writer working copy', async () => {
  const path = await import('node:path')
  const os = await import('node:os')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-sweep-')))
  try {
    const directory = path.join(root, 'agents')
    fs.mkdirSync(directory, { mode: 0o700 })
    const dead = (() => {
      for (let pid = 900_000; pid < 1_000_000; pid += 1) {
        try {
          process.kill(pid, 0)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EPERM') return pid
        }
      }
      throw Error('no dead process id was found')
    })()
    const session = 'a'.repeat(16)
    const binding = path.join(directory, `${session}-${crypto.randomUUID()}.binding`)
    const record: SleepRecord = {
      session, member: `m-${session}-1`, agent: 'Claude', resume: crypto.randomUUID(),
      last_active_ms: 1,
    }
    sleep_write(binding, record)
    const file = sleep_file(binding)
    const orphan = `${file}.${dead}.tmp`
    const live = `${file}.${process.pid}.tmp`
    fs.writeFileSync(orphan, JSON.stringify(record), { mode: 0o600 })
    fs.writeFileSync(live, JSON.stringify(record), { mode: 0o600 })

    expect(sleep_read(file)).toEqual(record)
    expect(fs.existsSync(orphan)).toBe(false)
    expect(fs.existsSync(live)).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
