import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import { names_handle, type Env } from '../names/worker'
import {
  handshake_ensure,
  handshake_file,
  https_name_file,
  identity_read,
  identity_write,
  names_client,
} from './own_name'

export function phone_book() {
  const kv = new Map<string, string>()
  const env: Env = {
    NAMES: {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
    },
    ZONE_NAME: 'yink.app',
  }
  const request = (async (url: string, init: RequestInit) => {
    const body = String(init.body)
    const headers = { 'content-length': String(body.length) }
    return names_handle(new Request(url, { ...init, headers, body }), env, Date.now())
  }) as unknown as typeof fetch
  return { client: names_client('https://names.test', request) }
}

test('the computer claims an identity, keeps it privately, and gets its handshake', async () => {
  const book = phone_book()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-'))
  expect(identity_read(dir)).toBeNull()
  expect(await handshake_ensure(dir, book.client)).toBeNull()

  const identity = await book.client.claim()
  identity_write(dir, identity)
  expect(identity_read(dir)).toEqual(identity)
  expect(fs.statSync(path.join(dir, https_name_file)).mode & 0o777).toBe(0o600)

  const handshake = await handshake_ensure(dir, book.client)
  expect(handshake).toMatch(/^[a-km-np-z2-9]{26}\.yink\.app$/)
  expect(fs.statSync(path.join(dir, handshake_file)).mode & 0o777).toBe(0o600)
  expect(await handshake_ensure(dir, book.client)).toBe(handshake)

  fs.chmodSync(path.join(dir, https_name_file), 0o644)
  expect(identity_read(dir)).toEqual({ refused: 'https.name is readable by others' })
})

test('existing tldraw-sync.com identity and handshake files migrate to yink.app', async () => {
  const book = phone_book()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-migrate-'))
  const label = 'k3f9q2mz7x4c'
  const door = 'b'.repeat(26)
  const secret = 'a'.repeat(64)

  fs.writeFileSync(
    path.join(dir, https_name_file),
    `${JSON.stringify({ name: `${label}.tldraw-sync.com`, secret })}\n`,
    { mode: 0o600 },
  )
  fs.writeFileSync(path.join(dir, handshake_file), `${door}.tldraw-sync.com\n`, { mode: 0o600 })

  expect(identity_read(dir)).toEqual({ name: `${label}.yink.app`, secret })
  expect(fs.readFileSync(path.join(dir, https_name_file), 'utf8')).toContain(`${label}.yink.app`)
  const offline = { ...book.client, handshake: async () => { throw new Error('offline') } }
  expect(await handshake_ensure(dir, offline)).toBe(`${door}.yink.app`)
  expect(fs.readFileSync(path.join(dir, handshake_file), 'utf8').trim()).toBe(`${door}.yink.app`)
  fs.writeFileSync(path.join(dir, handshake_file), `${door}.tldraw-sync.com\n`, { mode: 0o600 })
  await expect(handshake_ensure(dir, book.client)).rejects.toThrow()
  await expect(handshake_ensure(dir, book.client)).rejects.toThrow()
})

test('damaged or non-object identity JSON is refused instead of throwing', async () => {
  const book = phone_book()
  for (const content of ['{not json\n', 'null\n', '123\n']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-damaged-'))
    fs.writeFileSync(path.join(dir, https_name_file), content, { mode: 0o600 })
    expect(() => identity_read(dir)).not.toThrow()
    expect(identity_read(dir)).toEqual({ refused: `${https_name_file} holds damaged JSON` })
    expect(await handshake_ensure(dir, book.client)).toBeNull()
  }
})

test('a failed private write does not block the next attempt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-retry-'))
  const identity = { name: 'k3f9q2mz7x4c.yink.app', secret: 'a'.repeat(64) }
  const handshake = `${'b'.repeat(26)}.yink.app`
  const names = { claim: async () => identity, handshake: async () => handshake }
  const file = path.join(dir, handshake_file)
  identity_write(dir, identity)
  fs.mkdirSync(file)

  await expect(handshake_ensure(dir, names)).rejects.toThrow()
  fs.rmSync(file, { recursive: true })

  await expect(handshake_ensure(dir, names)).resolves.toBe(handshake)
  expect(fs.readFileSync(file, 'utf8')).toBe(`${handshake}\n`)
})

test('migrating https.name keeps an identity after a power cut', async () => {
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
    'unlinkSync']
  const held = new Map<string, unknown>()
  for (const name of calls) {
    if (typeof real[name] === 'function') held.set(name, real[name])
    if (typeof sim[name] === 'function') real[name] = sim[name]
  }
  const directory = '/home/person/board'
  const label = 'k3f9q2mz7x4c'
  const secret = 'a'.repeat(64)
  const original = `${JSON.stringify({ name: `${label}.tldraw-sync.com`, secret })}\n`
  try {
    files.make_folder(directory, 0o700, uid)
    files.make_file(`${directory}/${https_name_file}`, original, 0o600, uid)
    expect(identity_read(directory)).toMatchObject({ name: `${label}.yink.app`, secret })
    files.power_cut((bound) => (bound > 2 ? bound - 1 : 0))
    expect(identity_read(directory)).toMatchObject({ name: `${label}.yink.app`, secret })
  } finally {
    for (const [name, call] of held) real[name] = call
  }
})

test('a dead writer leaves no private working copy after the next save', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-sweep-'))
  const identity = { name: 'k3f9q2mz7x4c.yink.app', secret: 'a'.repeat(64) }
  const dead = Bun.spawnSync([process.execPath, '-e', '']).pid
  const orphan = path.join(dir, `${https_name_file}.${dead}.tmp`)
  fs.writeFileSync(orphan, `${JSON.stringify(identity)}\n`, { mode: 0o600 })
  const live = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'])
  const active = path.join(dir, `${https_name_file}.${live.pid}.tmp`)
  fs.writeFileSync(active, `${JSON.stringify(identity)}\n`, { mode: 0o600 })
  try {
    identity_write(dir, identity)
    expect(fs.existsSync(orphan)).toBe(false)
    expect(fs.existsSync(active)).toBe(true)
    expect(fs.existsSync(path.join(dir, https_name_file))).toBe(true)
  } finally {
    live.kill()
    await live.exited
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a linked data folder keeps identity files from being read or written outside', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'own-name-linked-'))
  try {
    const outside = path.join(root, 'outside')
    const data = path.join(root, 'data')
    fs.mkdirSync(outside)
    const identity = { name: 'abcdefghijkm.yink.app', secret: 'a'.repeat(64) }
    const kept = `${JSON.stringify(identity)}\n`
    fs.writeFileSync(path.join(outside, https_name_file), kept, { mode: 0o600 })
    fs.symlinkSync(outside, data)

    expect(identity_read(data)).toBeNull()
    expect(() => identity_write(data, identity)).toThrow()
    expect(fs.readFileSync(path.join(outside, https_name_file), 'utf8')).toBe(kept)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a transient identity read failure is refused instead of reported missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-read-error-'))
  const original = { name: 'k3f9q2mz7x4c.tldraw-sync.com', secret: 'a'.repeat(64) }
  const file = path.join(dir, https_name_file)
  fs.writeFileSync(file, `${JSON.stringify(original)}\n`, { mode: 0o600 })
  const real = fs.readSync
  let fail = true
  fs.readSync = ((...args: Parameters<typeof real>) => {
    if (fail) {
      fail = false
      throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
    }
    return real(...args)
  }) as typeof fs.readSync
  try {
    expect(identity_read(dir)).toEqual({ refused: `${https_name_file} cannot be read` })
    expect(fs.readFileSync(file, 'utf8')).toBe(`${JSON.stringify(original)}\n`)
    const current = { name: 'k3f9q2mz7x4c.yink.app', secret: 'a'.repeat(64) }
    identity_write(dir, current)
    fail = true
    expect(identity_read(dir)).toEqual({ refused: `${https_name_file} cannot be read` })
    expect(fs.readFileSync(file, 'utf8')).toBe(`${JSON.stringify(current)}\n`)
  } finally {
    fs.readSync = real
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('transient folder failures refuse a kept identity', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-folder-'))
  const original = { name: 'k3f9q2mz7x4c.tldraw-sync.com', secret: 'a'.repeat(64) }
  const kept = `${JSON.stringify(original)}\n`
  const file = path.join(dir, https_name_file)
  fs.writeFileSync(file, kept, { mode: 0o600 })
  const real = { open: fs.openSync, fstat: fs.fstatSync, close: fs.closeSync }
  const error = () => Object.assign(new Error('transient storage failure'), { code: 'EIO' })
  try {
    let once = true
    fs.openSync = ((...args: Parameters<typeof real.open>) => {
      if (!once || args[0] !== dir) return real.open(...args)
      once = false
      throw error()
    }) as typeof fs.openSync
    expect(identity_read(dir)).toEqual({ refused: `${https_name_file} cannot be read` })
    fs.openSync = real.open

    once = true
    fs.fstatSync = ((...args: Parameters<typeof real.fstat>) => {
      if (!once) return real.fstat(...args)
      once = false
      throw error()
    }) as typeof fs.fstatSync
    expect(identity_read(dir)).toEqual({ refused: `${https_name_file} cannot be read` })
    fs.fstatSync = real.fstat

    let dir_fd = -1
    once = true
    fs.openSync = ((...args: Parameters<typeof real.open>) => {
      const fd = real.open(...args)
      if (dir_fd === -1) dir_fd = fd
      return fd
    }) as typeof fs.openSync
    fs.closeSync = ((...args: Parameters<typeof real.close>) => {
      if (!once || args[0] !== dir_fd) return real.close(...args)
      once = false
      real.close(...args)
      throw error()
    }) as typeof fs.closeSync
    expect(identity_read(dir)).toEqual({ refused: `${https_name_file} cannot be read` })
    expect(fs.readFileSync(file, 'utf8')).toBe(kept)
  } finally {
    Object.assign(fs, { openSync: real.open, fstatSync: real.fstat, closeSync: real.close })
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a stale cached handshake address is replaced from the names service', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-stale-door-'))
  const identity = { name: 'k3f9q2mz7x4c.yink.app', secret: 'a'.repeat(64) }
  const correct = `${'b'.repeat(26)}.yink.app`
  const stale = `${'c'.repeat(26)}.yink.app`
  const names = { claim: async () => identity, handshake: async () => correct }
  try {
    identity_write(dir, identity)
    fs.writeFileSync(path.join(dir, handshake_file), `${stale}\n`, { mode: 0o600 })
    expect(await handshake_ensure(dir, names)).toBe(correct)
    expect(fs.readFileSync(path.join(dir, handshake_file), 'utf8')).toBe(`${correct}\n`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a former-zone cached door is replaced from the names service', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-old-door-'))
  const identity = { name: 'k3f9q2mz7x4c.yink.app', secret: 'a'.repeat(64) }
  const correct = `${'b'.repeat(26)}.yink.app`
  const names = { claim: async () => identity, handshake: async () => correct }
  try {
    identity_write(dir, identity)
    const stale = `${'c'.repeat(26)}.tldraw-sync.com`
    fs.writeFileSync(path.join(dir, handshake_file), `${stale}\n`, { mode: 0o600 })
    expect(await handshake_ensure(dir, names)).toBe(correct)
    expect(fs.readFileSync(path.join(dir, handshake_file), 'utf8')).toBe(`${correct}\n`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a transient identity read failure skips a stale cached door', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-read-stale-'))
  const identity = { name: 'k3f9q2mz7x4c.yink.app', secret: 'a'.repeat(64) }
  const correct = `${'b'.repeat(26)}.yink.app`
  const stale = `${'c'.repeat(26)}.yink.app`
  const names = { claim: async () => identity, handshake: async () => correct }
  const real = fs.readSync
  let reads = 0
  try {
    identity_write(dir, identity)
    fs.writeFileSync(path.join(dir, handshake_file), `${stale}\n`, { mode: 0o600 })
    fs.readSync = ((...args: Parameters<typeof real>) => {
      reads += 1
      if (reads === 2) {
        throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
      }
      return real(...args)
    }) as typeof fs.readSync
    expect(await handshake_ensure(dir, names)).toBeNull()
    expect(await handshake_ensure(dir, names)).toBe(correct)
  } finally {
    fs.readSync = real
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a names refusal or unusable answer is not served as a cached door', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-refused-door-'))
  const identity = { name: 'k3f9q2mz7x4c.yink.app', secret: 'a'.repeat(64) }
  const stale = `${'c'.repeat(26)}.yink.app`
  const unusable = names_client('https://names.test', (async () => {
    return new Response(JSON.stringify({ door: 'not-a-door' }), { status: 200 })
  }) as unknown as typeof fetch)
  try {
    identity_write(dir, identity)
    fs.writeFileSync(path.join(dir, handshake_file), `${stale}\n`, { mode: 0o600 })
    const book = phone_book()
    await expect(handshake_ensure(dir, book.client)).rejects.toThrow(/names \/door: 403/)
    await expect(handshake_ensure(dir, unusable)).rejects.toThrow(/not a handshake name/)
    expect(fs.readFileSync(path.join(dir, handshake_file), 'utf8').trim()).toBe(stale)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a folder sync failure after saving https.name keeps the migration', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-name-sync-fail-'))
  const original = { name: 'k3f9q2mz7x4c.tldraw-sync.com', secret: 'a'.repeat(64) }
  const current = { name: 'k3f9q2mz7x4c.yink.app', secret: 'a'.repeat(64) }
  fs.writeFileSync(path.join(dir, https_name_file), `${JSON.stringify(original)}\n`, {
    mode: 0o600,
  })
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
    expect(() => identity_read(dir)).not.toThrow()
    expect(identity_read(dir)).toEqual(current)
    expect(fs.readFileSync(path.join(dir, https_name_file), 'utf8')).toContain(current.name)
  } finally {
    fs.fsyncSync = real
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a names answer with no object is not an outage for the cached door', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-name-answer-'))
  const identity = { name: 'k3f9q2mz7x4c.yink.app', secret: 'a'.repeat(64) }
  const stale = `${'c'.repeat(26)}.yink.app`
  try {
    identity_write(dir, identity)
    fs.writeFileSync(path.join(dir, handshake_file), `${stale}\n`, { mode: 0o600 })
    const names = names_client(
      'https://names.test',
      (async () => new Response('null', { status: 200 })) as unknown as typeof fetch,
    )
    const served = await handshake_ensure(dir, names).then((door) => door, () => null)
    expect(served).toBeNull()
    expect(fs.readFileSync(path.join(dir, handshake_file), 'utf8').trim()).toBe(stale)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
