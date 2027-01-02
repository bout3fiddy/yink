import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spool_claim_stale_ms, spool_open, spool_put, spool_take } from './listen_spool'

test('after another waiter takes a released line, only it can settle that claim', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-'))
  const close = spool_open(directory)!
  try {
    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10 })
    spool_put(directory, line)
    const first = spool_take(directory)!
    first.release()
    const next = spool_take(directory)!
    expect(next.line).toBe(line)

    first.release()
    expect(spool_take(directory)).toBeNull()
    first.done()
    next.release()
    const last = spool_take(directory)!
    expect(last.line).toBe(line)
    last.done()
    last.release()
    spool_put(directory, line)
    expect(spool_take(directory)).toBeNull()
  } finally {
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a claim left by a waiter process that dies before done is offered again', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-'))
  let close = spool_open(directory)!
  try {
    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10, text: 'wake up' })
    spool_put(directory, line)

    const module_path = path.join(import.meta.dir, 'listen_spool.ts')
    const script =
      `import { spool_take } from ${JSON.stringify(module_path)}; ` +
      `const t = spool_take(${JSON.stringify(directory)}); ` +
      `if (!t) process.exit(2); process.stdout.write(t.line);`
    const died = Bun.spawnSync([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' })
    expect(died.exitCode).toBe(0)
    expect(died.stdout.toString()).toBe(line)
    expect(fs.readdirSync(path.join(directory, 'taken'))).toEqual([])

    close()
    close = spool_open(directory)!
    spool_put(directory, line)

    const next = spool_take(directory)
    expect(next?.line).toBe(line)
    next?.done()
    spool_put(directory, line)
    expect(spool_take(directory)).toBeNull()
  } finally {
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a replay during a live claim does not double-deliver; an expired claim is reclaimed', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-'))
  let close = spool_open(directory)!
  try {
    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10, text: 'in flight' })
    spool_put(directory, line)
    const live = spool_take(directory)!
    expect(live.line).toBe(line)

    close()
    close = spool_open(directory)!
    spool_put(directory, line)
    expect(spool_take(directory)).toBeNull()

    const next = spool_take(directory, Date.now() + spool_claim_stale_ms + 1000)!
    expect(next.line).toBe(line)
    live.release()
    expect(spool_take(directory)).toBeNull()
    next.done()
    spool_put(directory, line)
    expect(spool_take(directory)).toBeNull()
  } finally {
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a wall-clock step neither admits a second listener nor expires a live claim', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-'))
  const date_now = Date.now
  const close = spool_open(directory)!
  try {
    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10, text: 'held' })
    spool_put(directory, line)
    const before = Math.floor(os.uptime() * 1000)
    const held = spool_take(directory)!
    expect(held.line).toBe(line)

    Date.now = () => date_now() + 600_000
    const forward = spool_open(directory)
    if (forward !== null) forward()
    expect(forward).toBeNull()
    expect(spool_take(directory)).toBeNull()
    expect(spool_take(directory, before)).toBeNull()
    expect(spool_listening(directory, before)).toBe(true)

    Date.now = () => date_now() - 600_000
    const backward = spool_open(directory)
    if (backward !== null) backward()
    expect(backward).toBeNull()
    expect(spool_take(directory)).toBeNull()
  } finally {
    Date.now = date_now
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('at the hand-over limit the spool forgets an earlier epoch before the newest print', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-'))
  const future = new Date(Math.floor(os.uptime() * 1000) + spool_claim_stale_ms * 2)
  const close = spool_open(directory)!
  try {
    for (let i = 0; i < spool_taken_max; i += 1) {
      const file = path.join(directory, 'taken', `${String(i).padStart(6, '0')}.json`)
      const stamp = i % 2 === 0 ? new Date() : future
      fs.writeFileSync(file, '{}', { mode: 0o600 })
      fs.utimesSync(file, stamp, stamp)
    }

    const first = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10, text: 'first' })
    spool_put(directory, first)
    const one = spool_take(directory)!
    expect(one.line).toBe(first)
    one.done()

    const second = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 11, text: 'second' })
    spool_put(directory, second)
    const two = spool_take(directory)!
    expect(two.line).toBe(second)
    two.done()

    spool_put(directory, first)
    expect(spool_take(directory)).toBeNull()
  } finally {
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

import { spool_listening, spool_taken_max } from './listen_spool'

test('an idle listener does not rewrite its listening file', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-idle-'))
  const close = spool_open(directory)!
  const beat = path.join(directory, 'listening')
  const original = path.join(directory, 'original-beat')
  try {
    const opened = fs.statSync(beat)
    fs.linkSync(beat, original)
    await Bun.sleep(spool_stale_ms + 400)
    expect({
      replaced: fs.statSync(beat).ino !== opened.ino,
      listening: spool_listening(directory, Math.floor(os.uptime() * 1000)),
    }).toEqual({ replaced: false, listening: true })
  } finally {
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}, 20_000)
import { spool_stale_ms } from './listen_spool'

import { Clock } from '../simulation/outside/clock'
import { Files } from '../simulation/outside/files'
import { FilesApi, type Caller } from '../simulation/outside/files_api'

function power_cut_files(run: (files: Files) => void): void {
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
  const owner = { gone: false, enter: (call: () => void) => call() }
  const api = new FilesApi(files, caller, new Clock(now_ms), () => 'abc', () => 0, owner)
  const simulated = api.api as Record<string, unknown>
  const real = fs as unknown as Record<string, unknown>
  const names = [
    'readFileSync', 'statSync', 'writeFileSync', 'rmSync', 'openSync', 'closeSync',
    'fsyncSync', 'renameSync', 'mkdirSync', 'fstatSync', 'readSync', 'existsSync',
    'lstatSync', 'unlinkSync', 'readdirSync', 'linkSync', 'utimesSync',
  ]
  const held = new Map<string, unknown>()
  for (const name of names) {
    if (typeof real[name] === 'function') held.set(name, real[name])
    if (typeof simulated[name] === 'function') real[name] = simulated[name]
  }
  try {
    run(files)
  } finally {
    for (const [name, call] of held) real[name] = call
  }
}

test('a spooled request is still the whole line after a power cut', () => {
  const directory = '/home/person/spool'
  const uid = process.getuid?.() ?? 501
  const line = JSON.stringify({
    id: '01890000-0000-7000-8000-000000000001',
    created_at_ms: 10,
    text: 'draw this',
  })
  power_cut_files((files) => {
    for (const part of [directory, 'ready', 'claims', 'taken', 'drafts']) {
      files.make_folder(`${directory}/${part}`, 0o700, uid)
    }
    files.shut_down()
    spool_put(directory, line)
    files.power_cut((bound) => (bound > 3 ? bound - 1 : 0))
    expect(spool_take(directory)?.line).toBe(line)
  })
})

test('abandoned spool drafts disappear at open and while a listener runs', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-draft-'))
  const drafts = path.join(directory, 'drafts')
  const dead = Bun.spawnSync([process.execPath, '-e', '']).pid
  let close = spool_open(directory)!
  try {
    const first = path.join(drafts, `${dead}-${crypto.randomUUID()}`)
    const active = path.join(drafts, `${process.pid}-${crypto.randomUUID()}`)
    fs.writeFileSync(first, '{}', { mode: 0o600 })
    fs.writeFileSync(active, '{}', { mode: 0o600 })
    close()
    close = spool_open(directory)!
    expect({ orphan: fs.existsSync(first), active: fs.existsSync(active) }).toEqual({
      orphan: false,
      active: true,
    })

    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10, text: 'wake up' })
    spool_put(directory, line)
    const second = path.join(drafts, `${dead}-${crypto.randomUUID()}`)
    fs.writeFileSync(second, '{}', { mode: 0o600 })
    spool_put(directory, line)
    expect(fs.existsSync(second)).toBe(false)
  } finally {
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a delivered spool line is kept when the folder sync fails', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-sync-'))
  const close = spool_open(directory)!
  close()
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
    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10, text: 'hello' })
    let threw: unknown = null
    try {
      spool_put(directory, line)
    } catch (error) {
      threw = error
    }
    expect(threw).toBeNull()
    expect(spool_take(directory)?.line).toBe(line)
  } finally {
    fs.fsyncSync = real
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a spooled request linked to an outside text file is not taken as a request', () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-link-')))
  const close = spool_open(directory)
  try {
    const outside = path.join(directory, 'outside.txt')
    fs.writeFileSync(outside, 'outside secret line\n')
    const name = '0000000000000001-11111111-1111-1111-1111-111111111111.json'
    fs.symlinkSync(outside, path.join(directory, 'ready', name))
    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10 })
    spool_put(directory, line)
    expect(spool_take(directory)?.line).toBe(line)
  } finally {
    if (close !== null) close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('two listeners starting together are not both admitted', async () => {
  const spool = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-race-'))
  const sync = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-sync-'))
  const drafts = path.join(spool, 'drafts')
  fs.mkdirSync(drafts, { recursive: true, mode: 0o700 })
  for (let count = 0; count < 2000; count += 1) {
    fs.writeFileSync(path.join(drafts, `${process.pid}-${crypto.randomUUID()}`), '{}', {
      mode: 0o600,
    })
  }
  const module_path = path.join(import.meta.dir, 'listen_spool.ts')
  const script = (mark: string) => [
    `import fs from 'node:fs'`,
    `import { spool_open } from ${JSON.stringify(module_path)}`,
    `fs.writeFileSync(${JSON.stringify(path.join(sync, `${mark}.ready`))}, '')`,
    `while (!fs.existsSync(${JSON.stringify(path.join(sync, 'go'))})) {}`,
    `const close = spool_open(${JSON.stringify(spool)})`,
    `process.stdout.write(close === null ? 'busy\\n' : 'got\\n')`,
    `if (close !== null) setTimeout(() => { close(); process.exit(0) }, 5000)`,
  ].join('\n')
  const options = { stdout: 'pipe' as const }
  const a = Bun.spawn([process.execPath, '-e', script('a')], options)
  const b = Bun.spawn([process.execPath, '-e', script('b')], options)
  const first_line = async (stdout: ReadableStream<Uint8Array>) => {
    const { value } = await stdout.getReader().read()
    return value === undefined ? '' : new TextDecoder().decode(value).trim()
  }
  try {
    const ready = () =>
      fs.existsSync(path.join(sync, 'a.ready')) && fs.existsSync(path.join(sync, 'b.ready'))
    const until = Date.now() + 20_000
    while (!ready() && Date.now() < until) await Bun.sleep(5)
    expect(ready()).toBe(true)
    fs.writeFileSync(path.join(sync, 'go'), '')
    const [first, second] = await Promise.all([first_line(a.stdout), first_line(b.stdout)])
    expect([first, second].filter((word) => word === 'got').length).toBe(1)
    expect(spool_listening(spool, Math.floor(os.uptime() * 1000))).toBe(true)
  } finally {
    a.kill()
    b.kill()
    await Promise.all([a.exited, b.exited])
    fs.rmSync(spool, { recursive: true, force: true })
    fs.rmSync(sync, { recursive: true, force: true })
  }
}, 30_000)

test('a spool whose drafts folder reaches outside is refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spool-drafts-')))
  try {
    const directory = path.join(root, 'spool')
    const outside = path.join(root, 'outside')
    const id = '01890000-0000-7000-8000-000000000001'
    fs.mkdirSync(path.join(directory, 'ready'), { recursive: true, mode: 0o700 })
    fs.mkdirSync(outside, { mode: 0o700 })
    fs.writeFileSync(
      path.join(directory, 'ready', `0000000000000010-${id}.json`),
      JSON.stringify({ id, created_at_ms: 10, text: 'wake up' }),
      { mode: 0o600 },
    )
    fs.symlinkSync(outside, path.join(directory, 'drafts'))
    expect(() => spool_take(directory)).toThrow()
    expect(fs.readdirSync(outside)).toEqual([])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a spooled request is kept where hard links are unavailable', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-'))
  const close = spool_open(directory)!
  const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 1_700_000_000_000 })
  const real = fs.linkSync
  try {
    fs.linkSync = (() => {
      throw Object.assign(new Error('hard links are unavailable'), { code: 'EPERM' })
    }) as typeof fs.linkSync
    expect(() => spool_put(directory, line)).not.toThrow()
  } finally {
    fs.linkSync = real
  }
  const ready = path.join(directory, 'ready')
  const written = fs
    .readdirSync(ready)
    .map((name) => fs.readFileSync(path.join(ready, name), 'utf8'))
  expect(written).toEqual([line])
  close()
  fs.rmSync(directory, { recursive: true, force: true })
})

test('a new listener takes over a stale beat where hard links report ENOTSUP', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-enotsup-'))
  for (const part of ['', 'ready', 'claims', 'taken', 'drafts']) {
    fs.mkdirSync(path.join(directory, part), { recursive: true, mode: 0o700 })
  }
  const died = Bun.spawnSync([process.execPath, '-e', '']).pid
  const beat = path.join(directory, 'listening')
  fs.writeFileSync(beat, `${died} ${crypto.randomUUID()}\n`, { mode: 0o600 })
  const stamped = new Date(0)
  fs.utimesSync(beat, stamped, stamped)
  const real = fs.linkSync
  fs.linkSync = (() => {
    throw Object.assign(new Error('hard links are unavailable'), { code: 'ENOTSUP' })
  }) as typeof fs.linkSync
  let threw: unknown = null
  let close: (() => void) | null = null
  try {
    close = spool_open(directory)
  } catch (error) {
    threw = error
  } finally {
    fs.linkSync = real
  }
  expect(threw).toBeNull()
  expect(close).not.toBeNull()
  close?.()
  fs.rmSync(directory, { recursive: true, force: true })
})

test('a spool refused for a linked folder writes nothing before the refusal', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-link-')))
  try {
    const outside = path.join(root, 'outside')
    const linked = path.join(root, 'spool-link')
    fs.mkdirSync(outside, { mode: 0o700 })
    fs.symlinkSync(outside, linked)
    expect(() => spool_open(linked)).toThrow()
    expect(fs.readdirSync(outside)).toEqual([])

    const spool = path.join(root, 'spool')
    const drafts_outside = path.join(root, 'drafts-outside')
    fs.mkdirSync(spool, { mode: 0o700 })
    fs.mkdirSync(drafts_outside, { mode: 0o700 })
    fs.symlinkSync(drafts_outside, path.join(spool, 'drafts'))
    expect(() => spool_open(spool)).toThrow()
    expect(fs.readdirSync(spool).sort()).toEqual(['drafts'])
    expect(fs.readdirSync(drafts_outside)).toEqual([])

    const id = '01890000-0000-7000-8000-000000000001'
    fs.mkdirSync(path.join(spool, 'ready'), { mode: 0o700 })
    fs.writeFileSync(
      path.join(spool, 'ready', `0000000000000010-${id}.json`),
      JSON.stringify({ id, created_at_ms: 10 }),
      { mode: 0o600 },
    )
    expect(() => spool_take(spool)).toThrow()
    expect(fs.readdirSync(spool).sort()).toEqual(['drafts', 'ready'])
    expect(fs.readdirSync(drafts_outside)).toEqual([])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
