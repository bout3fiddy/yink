import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'bun:test'
import { body_admit } from './http_body'
import {
  process_started,
  version_here,
  update_record_read,
  update_record_write,
  update_refused,
  updating_ms_max,
} from '../cli/update'
import { update_answer, update_route } from './http_update'

const now_ms = 1_800_000_000_000
const minute_ms = 60_000
const at = (minutes_ago: number) => now_ms - minutes_ago * minute_ms

test('Settings is told of a newer release, an update under way, done, failed, or none', () => {
  expect(update_answer(null, '9.9.9', null, now_ms)).toMatchObject({
    version: version_here,
    latest: '9.9.9',
    state: 'idle',
  })
  expect(update_answer(null, null, null, now_ms).latest).toBeNull()

  const going = { state: 'updating', from: version_here, to: '9.9.9' } as const
  expect(update_answer({ ...going, at_ms: at(2) }, null, null, now_ms)).toMatchObject({
    state: 'updating',
    latest: '9.9.9',
  })
  expect(update_answer({ ...going, at_ms: at(11) }, '9.9.9', null, now_ms)).toMatchObject({
    state: 'failed',
    words: 'The update did not finish.',
  })

  const done = { state: 'done', from: '0.0.1', to: version_here } as const
  expect(update_answer({ ...done, at_ms: at(5) }, version_here, null, now_ms)).toMatchObject({
    state: 'done',
    from: '0.0.1',
  })
  expect(update_answer({ ...done, at_ms: at(61) }, version_here, null, now_ms).state).toBe('idle')

  const failed = { ...going, state: 'failed', words: 'The download stopped.' } as const
  expect(update_answer({ ...failed, at_ms: at(30) }, '9.9.9', null, now_ms)).toMatchObject({
    state: 'failed',
    words: 'The download stopped.',
  })
  expect(update_answer({ ...failed, at_ms: at(25 * 60) }, '9.9.9', null, now_ms).state).toBe('idle')
  expect(update_answer(null, '9.9.9', 'Update it with git pull.', now_ms).refused).toBe(
    'Update it with git pull.',
  )
})

test('GET /api/update?fresh=1 checks right away and keeps last known on error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-'))
  const file = path.join(dir, 'latest')
  const before = process.env.TLDRAW_SYNC_RELEASES_URL
  try {
    fs.writeFileSync(file, '1.7.0\n')
    process.env.TLDRAW_SYNC_RELEASES_URL = pathToFileURL(file).href

    const first = (await (
      await update_route(new Request('http://local/api/update'), true, 'test')
    ).json()) as { latest: string | null }
    expect(first.latest).toBe('1.7.0')

    fs.writeFileSync(file, '1.8.0\n')
    const cached = (await (
      await update_route(new Request('http://local/api/update'), true, 'test')
    ).json()) as { latest: string | null }
    expect(cached.latest).toBe('1.7.0')

    const fresh = (await (
      await update_route(new Request('http://local/api/update?fresh=1'), true, 'test')
    ).json()) as { latest: string | null }
    expect(fresh.latest).toBe('1.8.0')

    const after = (await (
      await update_route(new Request('http://local/api/update'), true, 'test')
    ).json()) as { latest: string | null }
    expect(after.latest).toBe('1.8.0')

    fs.rmSync(file)
    const offline = (await (
      await update_route(new Request('http://local/api/update?fresh=1'), true, 'test')
    ).json()) as { latest: string | null }
    expect(offline.latest).toBe('1.8.0')
  } finally {
    if (before === undefined) delete process.env.TLDRAW_SYNC_RELEASES_URL
    else process.env.TLDRAW_SYNC_RELEASES_URL = before
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a pending update ends when the initiating device is unpaired', async () => {
  expect(update_refused()).not.toBeNull()
  const request = new Request('http://local/api/update', { method: 'POST', body: '{}' })
  let current = true
  body_admit(request, () => current)
  const reply = update_route(request, true, 'test')
  current = false
  expect((await reply).status).toBe(403)
})

test('concurrent POST /api/update requests launch only one updater', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-race-'))
  const [data, home, bin] = [
    path.join(root, 'data'),
    path.join(root, 'home'),
    path.join(root, 'bin'),
  ]
  const [marker, release, launcher] = [
    path.join(root, 'launches'),
    path.join(root, 'release'),
    path.join(root, 'launcher'),
  ]
  fs.mkdirSync(home)
  fs.mkdirSync(bin)
  fs.writeFileSync(release, '99.0.0\n')
  fs.writeFileSync(launcher, `#!/bin/sh\nprintf 'started\\n' >> '${marker}'\n`)
  fs.chmodSync(launcher, 0o700)
  fs.writeFileSync(path.join(bin, 'systemd-run'), '#!/bin/sh\nexit 1\n')
  fs.chmodSync(path.join(bin, 'systemd-run'), 0o700)

  const keys = [
    'HOME', 'PATH', 'BOARD_DATA_DIR', 'TLDRAW_SYNC_RELEASES_URL', 'TLDRAW_SYNC_INSTALL_URL',
  ] as const
  const saved_exec = process.execPath
  const saved_env = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  try {
    process.execPath = launcher
    process.env.HOME = home
    process.env.PATH = bin
    process.env.BOARD_DATA_DIR = data
    process.env.TLDRAW_SYNC_RELEASES_URL = pathToFileURL(release).href
    process.env.TLDRAW_SYNC_INSTALL_URL = 'https://example.invalid/install'

    const press = () =>
      update_route(new Request('http://local/api/update', { method: 'POST' }), true, 'test')
    const [first, second] = await Promise.all([press(), press()])
    expect([first.status, second.status]).toEqual([200, 200])
    expect(await first.json()).toMatchObject({ state: 'updating', latest: '99.0.0' })
    expect(await second.json()).toMatchObject({ state: 'updating', latest: '99.0.0' })

    for (let waited = 0; waited < 1000 && !fs.existsSync(marker); waited += 10) await Bun.sleep(10)
    await Bun.sleep(100)
    const starts = fs.existsSync(marker)
      ? fs.readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).length
      : 0
    expect(starts).toBe(1)
  } finally {
    process.execPath = saved_exec
    for (const k of keys) {
      if (saved_env[k] === undefined) delete process.env[k]
      else process.env[k] = saved_env[k]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a failed updater launch records failure and allows an immediate retry', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-launch-'))
  const [data, bin] = [path.join(root, 'data'), path.join(root, 'bin')]
  const [marker, release, launcher] = [
    path.join(root, 'launches'),
    path.join(root, 'release'),
    path.join(root, 'launcher'),
  ]
  const blocked = path.join(data, 'settings.json')
  fs.mkdirSync(blocked, { recursive: true })
  fs.mkdirSync(bin)
  fs.writeFileSync(release, '99.0.0\n')
  fs.writeFileSync(launcher, `#!/bin/sh\nprintf 'started\\n' >> '${marker}'\n`)
  fs.chmodSync(launcher, 0o700)
  fs.writeFileSync(path.join(bin, 'systemd-run'), '#!/bin/sh\nexit 1\n')
  fs.chmodSync(path.join(bin, 'systemd-run'), 0o700)

  const keys = [
    'HOME', 'PATH', 'BOARD_DATA_DIR', 'TLDRAW_SYNC_RELEASES_URL', 'TLDRAW_SYNC_INSTALL_URL',
  ] as const
  const saved_exec = process.execPath
  const saved_env = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  try {
    process.execPath = launcher
    process.env.HOME = root
    process.env.PATH = bin
    process.env.BOARD_DATA_DIR = data
    process.env.TLDRAW_SYNC_RELEASES_URL = pathToFileURL(release).href
    process.env.TLDRAW_SYNC_INSTALL_URL = 'https://example.invalid/install'

    const press = () =>
      update_route(new Request('http://local/api/update', { method: 'POST' }), true, 'test')
    await expect(press()).rejects.toThrow()
    expect(update_record_read(data)).toMatchObject({
      state: 'failed',
      to: '99.0.0',
      words: 'The update did not start.',
    })

    fs.rmdirSync(blocked)
    const retry = await press()
    expect(retry.status).toBe(200)
    expect(await retry.json()).toMatchObject({ state: 'updating', latest: '99.0.0' })
    for (let waited = 0; waited < 1000 && !fs.existsSync(marker); waited += 10) await Bun.sleep(10)
    const starts = fs.existsSync(marker)
      ? fs.readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).length
      : 0
    expect(starts).toBe(1)
  } finally {
    process.execPath = saved_exec
    for (const k of keys) {
      if (saved_env[k] === undefined) delete process.env[k]
      else process.env[k] = saved_env[k]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('GET and POST /api/update report updating while a live lock ages past max', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-live-'))
  const [data, bin] = [path.join(root, 'data'), path.join(root, 'bin')]
  const [marker, release, launcher] = [
    path.join(root, 'launches'),
    path.join(root, 'release'),
    path.join(root, 'launcher'),
  ]
  fs.mkdirSync(data, { recursive: true })
  fs.mkdirSync(bin)
  fs.writeFileSync(release, '99.0.0\n')
  fs.writeFileSync(launcher, `#!/bin/sh\nprintf 'started\\n' >> '${marker}'\n`)
  fs.chmodSync(launcher, 0o700)
  fs.writeFileSync(path.join(bin, 'systemd-run'), '#!/bin/sh\nexit 1\n')
  fs.chmodSync(path.join(bin, 'systemd-run'), 0o700)

  const holder = Bun.spawn(['sleep', '60'])
  const keys = [
    'HOME', 'PATH', 'BOARD_DATA_DIR', 'TLDRAW_SYNC_RELEASES_URL', 'TLDRAW_SYNC_INSTALL_URL',
  ] as const
  const saved_exec = process.execPath
  const saved_env = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  try {
    const aged = Date.now() - updating_ms_max - 1000
    const lock = {
      pid: holder.pid,
      started: process_started(holder.pid)!,
      token: '0123456789abcdef',
      to: '99.0.0',
      at_ms: aged,
    }
    fs.writeFileSync(path.join(data, 'update.lock'), JSON.stringify(lock))
    update_record_write({ state: 'updating', from: version_here, to: '99.0.0', at_ms: aged }, data)
    process.execPath = launcher
    process.env.HOME = root
    process.env.PATH = bin
    process.env.BOARD_DATA_DIR = data
    process.env.TLDRAW_SYNC_RELEASES_URL = pathToFileURL(release).href
    process.env.TLDRAW_SYNC_INSTALL_URL = 'https://example.invalid/install'
    const got = await update_route(new Request('http://local/api/update?fresh=1'), true, 'test')
    expect(await got.json()).toMatchObject({ state: 'updating', latest: '99.0.0' })
    const post = await update_route(
      new Request('http://local/api/update', { method: 'POST' }),
      true,
      'test',
    )
    expect(post.status).toBe(200)
    expect(await post.json()).toMatchObject({ state: 'updating', latest: '99.0.0' })
    expect(fs.existsSync(marker)).toBe(false)

    holder.kill()
    await holder.exited
    const after = await update_route(new Request('http://local/api/update'), true, 'test')
    expect(await after.json()).toMatchObject({
      state: 'failed',
      words: 'The update did not finish.',
    })
  } finally {
    holder.kill()
    await holder.exited
    process.execPath = saved_exec
    for (const k of keys) {
      if (saved_env[k] === undefined) delete process.env[k]
      else process.env[k] = saved_env[k]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a detached updater exiting before lock settles failed and allows retry', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-child-'))
  const data = path.join(root, 'data')
  const install = path.join(root, 'install.sh')
  fs.mkdirSync(data, { recursive: true })
  fs.writeFileSync(install, '#!/bin/sh\nexit 0\n', { mode: 0o700 })

  let requests = 0
  let succeed = false
  const release = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      requests += 1
      return succeed || requests === 1
        ? new Response(null, { status: 302, headers: { location: '/tag/v99.0.0' } })
        : new Response(null, { status: 503 })
    },
  })

  const keys = [
    'HOME', 'YINK_HOME', 'BOARD_DATA_DIR', 'YINK_SETTINGS',
    'TLDRAW_SYNC_RELEASES_URL', 'TLDRAW_SYNC_INSTALL_URL',
  ] as const
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  try {
    process.env.HOME = root
    process.env.YINK_HOME = root
    process.env.BOARD_DATA_DIR = data
    delete process.env.YINK_SETTINGS
    process.env.TLDRAW_SYNC_RELEASES_URL = `${release.url}releases/latest`
    process.env.TLDRAW_SYNC_INSTALL_URL = `file://${install}`

    const press = () =>
      update_route(new Request('http://local/api/update', { method: 'POST' }), true, 'test')
    expect((await press()).status).toBe(200)
    for (let waited = 0; waited < 4000 && requests < 2; waited += 10) await Bun.sleep(10)
    expect(requests).toBeGreaterThanOrEqual(2)
    for (let waited = 0; waited < 2000; waited += 10) {
      if (update_record_read(data)?.state === 'failed') break
      await Bun.sleep(10)
    }
    expect(update_record_read(data)).toMatchObject({ state: 'failed', to: '99.0.0' })

    succeed = true
    const retry = await press()
    expect(retry.status).toBe(200)
    expect(requests).toBeGreaterThan(2)
    for (let waited = 0; waited < 4000; waited += 10) {
      if (update_record_read(data)?.state === 'done') break
      await Bun.sleep(10)
    }
    expect(update_record_read(data)).toMatchObject({ state: 'done', to: '99.0.0' })
  } finally {
    release.stop(true)
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== 'linux' || !fs.existsSync('/run/systemd/system'))(
  'a systemd handoff whose updater fails execve settles to failed',
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-systemd-exec-'))
    const data = path.join(root, 'data')
    const bin = path.join(root, 'bin')
    const release = path.join(root, 'release')
    const marker = path.join(root, 'called')
    fs.mkdirSync(data)
    fs.mkdirSync(bin)
    fs.writeFileSync(release, '99.0.0\n')
    fs.writeFileSync(
      path.join(bin, 'systemd-run'),
      [
        '#!/bin/sh',
        `printf 'called\\n' > '${marker}'`,
        'exec_type=0',
        'while [ "$#" -gt 0 ]; do',
        '  case "$1" in',
        '    --wait|*Type=exec*) exec_type=1 ;;',
        '    --) shift; break ;;',
        '  esac',
        '  shift',
        'done',
        'if [ "$#" -gt 0 ] && [ -x "$1" ]; then "$@" >/dev/null 2>&1',
        'elif [ "$exec_type" -eq 1 ]; then exit 127',
        'fi',
        'exit 0',
      ].join('\n'),
      { mode: 0o700 },
    )

    const keys = [
      'HOME', 'YINK_HOME', 'BOARD_DATA_DIR', 'YINK_SETTINGS', 'PATH',
      'TLDRAW_SYNC_RELEASES_URL', 'TLDRAW_SYNC_INSTALL_URL',
    ] as const
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
    const saved_exec = process.execPath
    try {
      process.execPath = path.join(root, 'missing-bun')
      process.env.HOME = root
      process.env.YINK_HOME = root
      process.env.BOARD_DATA_DIR = data
      delete process.env.YINK_SETTINGS
      process.env.PATH = `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`
      process.env.TLDRAW_SYNC_RELEASES_URL = pathToFileURL(release).href
      process.env.TLDRAW_SYNC_INSTALL_URL = 'https://example.invalid/install'

      const reply = await update_route(
        new Request('http://local/api/update', { method: 'POST' }),
        true,
        'test',
      )
      expect(reply.status).toBe(200)
      for (let waited = 0; waited < 2000; waited += 25) {
        if (update_record_read(data)?.state === 'failed') break
        await Bun.sleep(25)
      }
      expect(fs.existsSync(marker)).toBe(true)
      expect(update_record_read(data)).toMatchObject({ state: 'failed', to: '99.0.0' })
    } finally {
      process.execPath = saved_exec
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
      fs.rmSync(root, { recursive: true, force: true })
    }
  },
)

test('a failed first release check is retried on the next read', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-retry-'))
  const file = path.join(dir, 'latest')
  const before = process.env.TLDRAW_SYNC_RELEASES_URL
  const module_path = './http_update?failed-first-release-check'
  const { update_route: route } = await import(module_path)
  try {
    process.env.TLDRAW_SYNC_RELEASES_URL = pathToFileURL(file).href
    const failed = (await (
      await route(new Request('http://local/api/update'), true, 'test')
    ).json()) as { latest: string | null }
    expect(failed.latest).toBeNull()

    fs.writeFileSync(file, '1.7.0\n')
    const after = (await (
      await route(new Request('http://local/api/update'), true, 'test')
    ).json()) as { latest: string | null }
    expect(after.latest).toBe('1.7.0')
  } finally {
    if (before === undefined) delete process.env.TLDRAW_SYNC_RELEASES_URL
    else process.env.TLDRAW_SYNC_RELEASES_URL = before
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a record that reached the running version is done, not updating', () => {
  const switched = { state: 'updating', from: '0.0.1', to: version_here } as const
  expect(update_answer({ ...switched, at_ms: at(2) }, version_here, null, now_ms)).toMatchObject({
    state: 'done',
    from: '0.0.1',
  })
  expect(
    update_answer({ ...switched, at_ms: at(11) }, version_here, null, now_ms),
  ).toMatchObject({ state: 'done', from: '0.0.1' })
  expect(update_answer({ ...switched, at_ms: at(61) }, version_here, null, now_ms).state).toBe(
    'idle',
  )
})

test('a future stamped update record does not stretch its shown windows', () => {
  const going = { state: 'updating', from: version_here, to: '9.9.9' } as const
  expect(update_answer({ ...going, at_ms: at(-2) }, '9.9.9', null, now_ms)).toMatchObject({
    state: 'failed',
    words: 'The update did not finish.',
  })
  expect(update_answer({ ...going, at_ms: at(-2 * 24 * 60) }, '9.9.9', null, now_ms).state).toBe(
    'idle',
  )
  const done = { state: 'done', from: '0.0.1', to: version_here } as const
  expect(
    update_answer({ ...done, at_ms: at(-2 * 24 * 60) }, version_here, null, now_ms).state,
  ).toBe('idle')
  const failed = { ...going, state: 'failed', words: 'The download stopped.' } as const
  expect(
    update_answer({ ...failed, at_ms: at(-2 * 24 * 60) }, '9.9.9', null, now_ms).state,
  ).toBe('idle')
})

test('a reader joining the update lookup during a press reports the fresh update', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-reader-'))
  const [data, home, bin] = [
    path.join(root, 'data'),
    path.join(root, 'home'),
    path.join(root, 'bin'),
  ]
  const launcher = path.join(root, 'launcher')
  fs.mkdirSync(home)
  fs.mkdirSync(bin)
  fs.mkdirSync(data, { recursive: true })
  fs.writeFileSync(launcher, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  fs.writeFileSync(path.join(bin, 'systemd-run'), '#!/bin/sh\nexit 1\n')
  fs.chmodSync(path.join(bin, 'systemd-run'), 0o700)

  let release: (() => void) | null = null
  const seen = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      seen.resolve()
      return new Promise<Response>((done) => {
        release = () =>
          done(new Response(null, { status: 302, headers: { location: '/tag/v99.0.0' } }))
      })
    },
  })

  const keys = [
    'HOME', 'PATH', 'BOARD_DATA_DIR', 'TLDRAW_SYNC_RELEASES_URL', 'TLDRAW_SYNC_INSTALL_URL',
  ] as const
  const saved_exec = process.execPath
  const saved_env = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  try {
    process.execPath = launcher
    process.env.HOME = home
    process.env.PATH = bin
    process.env.BOARD_DATA_DIR = data
    process.env.TLDRAW_SYNC_RELEASES_URL = `${server.url}latest`
    process.env.TLDRAW_SYNC_INSTALL_URL = 'https://example.invalid/install'
    const module_path = './http_update?reader-joining-update-press'
    const { update_route: route } = await import(module_path)

    const press = route(new Request('http://local/api/update', { method: 'POST' }), true, 'test')
    await seen.promise
    const read = route(new Request('http://local/api/update?fresh=1'), true, 'test')
    await Bun.sleep(25)
    release!()
    const [press_reply, read_reply] = await Promise.all([press, read])
    expect(press_reply.status).toBe(200)
    expect(await press_reply.json()).toMatchObject({ state: 'updating', latest: '99.0.0' })
    expect(await read_reply.json()).toMatchObject({ state: 'updating', latest: '99.0.0' })
  } finally {
    server.stop(true)
    process.execPath = saved_exec
    for (const k of keys) {
      if (saved_env[k] === undefined) delete process.env[k]
      else process.env[k] = saved_env[k]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})


function update_marker_starts(marker: string): number {
  return fs.existsSync(marker)
    ? fs.readFileSync(marker, 'utf8').split('\n').filter((line) => line === 'started').length
    : 0
}

test('an unreadable live update lock starts no second updater', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-eio-'))
  const data = path.join(root, 'data')
  const bin = path.join(root, 'bin')
  const marker = path.join(root, 'starts')
  const release = path.join(root, 'release')
  const launcher = path.join(root, 'launcher')
  fs.mkdirSync(data, { recursive: true })
  fs.mkdirSync(bin)
  fs.writeFileSync(release, '99.0.0\n')
  fs.writeFileSync(launcher, `#!/bin/sh\nprintf 'started\\n' >> '${marker}'\n`, { mode: 0o700 })
  fs.writeFileSync(path.join(bin, 'systemd-run'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const holder = Bun.spawn(['sleep', '60'])
  const keys = [
    'HOME', 'PATH', 'BOARD_DATA_DIR', 'TLDRAW_SYNC_RELEASES_URL', 'TLDRAW_SYNC_INSTALL_URL',
  ] as const
  const saved_exec = process.execPath
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  const real_open = fs.openSync
  const { spyOn } = await import('bun:test')
  const spy = spyOn(fs, 'openSync').mockImplementation(((...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].endsWith('/update.lock')) {
      throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
    }
    return (real_open as (...open_args: unknown[]) => unknown)(...args)
  }) as typeof fs.openSync)
  try {
    const aged = Date.now() - updating_ms_max - 1000
    fs.writeFileSync(
      path.join(data, 'update.lock'),
      JSON.stringify({
        pid: holder.pid,
        started: process_started(holder.pid)!,
        token: '0123456789abcdef',
        to: '99.0.0',
        at_ms: aged,
      }),
    )
    update_record_write({ state: 'updating', from: version_here, to: '99.0.0', at_ms: aged }, data)
    process.execPath = launcher
    process.env.HOME = root
    process.env.PATH = bin
    process.env.BOARD_DATA_DIR = data
    process.env.TLDRAW_SYNC_RELEASES_URL = pathToFileURL(release).href
    process.env.TLDRAW_SYNC_INSTALL_URL = 'https://example.invalid/install'
    const post = await update_route(
      new Request('http://local/api/update', { method: 'POST' }),
      true,
      'test',
    )
    await post.text()
    let starts = 0
    for (let waited = 0; waited < 1000; waited += 25) {
      starts = update_marker_starts(marker)
      if (starts > 0) break
      await Bun.sleep(25)
    }
    expect(starts).toBe(0)
  } finally {
    spy.mockRestore()
    holder.kill()
    await holder.exited
    process.execPath = saved_exec
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})
