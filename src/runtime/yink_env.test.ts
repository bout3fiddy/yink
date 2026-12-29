import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  install_home,
  settings_collect,
  settings_file_name,
  settings_read,
  settings_write,
  yink_env,
} from './yink_env'

test('Yink settings win while existing service and SDK settings survive', () => {
  const env = {
    TLDRAW_SYNC_WAY_IN: '1',
    TLDRAW_SYNC_HOME: 'old-home',
    TLDRAW_LICENSE_KEY: 'user',
    YINK_WAY_IN: '0',
    YINK_PACKS: 'catalog',
  }
  yink_env(env)
  expect(env).toMatchObject({
    TLDRAW_SYNC_WAY_IN: '0',
    TLDRAW_SYNC_HOME: 'old-home',
    TLDRAW_SYNC_PACKS: 'catalog',
    TLDRAW_LICENSE_KEY: 'user',
  })
})

test('install_home maps flat, current link and release folders to one home', () => {
  expect(install_home('/opt/yink')).toBe('/opt/yink')
  expect(install_home('/opt/yink/current')).toBe('/opt/yink')
  expect(install_home('/opt/yink/releases/2.0.0.abc')).toBe('/opt/yink')
})

test('settings_write writes mode 0600 and settings_read refuses links and loose modes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-settings-'))
  try {
    const file = path.join(root, 'settings.json')
    settings_write(file, {
      YINK_WAY_IN: 'saved',
      YINK_PORT: '8444',
      OTHER: 'ignored',
      YINK_HOME: '/ignored',
    })
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(settings_read(file)).toEqual({ YINK_PORT: '8444', YINK_WAY_IN: 'saved' })

    // Explicit legacy override is not clobbered by a saved YINK_* alias.
    const env: NodeJS.ProcessEnv = { TLDRAW_SYNC_WAY_IN: 'override' }
    yink_env(env, root)
    expect(env.TLDRAW_SYNC_WAY_IN).toBe('override')
    expect(env.YINK_PORT).toBe('8444')
    expect(env.TLDRAW_SYNC_PORT).toBe('8444')

    const link = path.join(root, 'link.json')
    fs.symlinkSync(file, link)
    expect(settings_read(link)).toEqual({})

    fs.chmodSync(file, 0o664)
    expect(settings_read(file)).toEqual({})
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('settings_collect drops stale saved aliases and keeps YINK_* ahead of TLDRAW_SYNC_*', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-settings-'))
  try {
    const file = path.join(root, settings_file_name)
    const data = path.join(root, 'data')

    // Saved canonical setting must not clobber an explicit legacy override after collection.
    settings_write(file, { YINK_WAY_IN: '1', YINK_PORT: '8444' })
    const env: NodeJS.ProcessEnv = { TLDRAW_SYNC_WAY_IN: '0' }
    yink_env(env, root)
    expect(env.TLDRAW_SYNC_WAY_IN).toBe('0')

    settings_write(file, settings_collect(env, data, file))
    expect(settings_read(file)).not.toMatchObject({ YINK_WAY_IN: '1' })
    const next: NodeJS.ProcessEnv = {}
    yink_env(next, root)
    expect(next.TLDRAW_SYNC_WAY_IN).toBe('0')
    expect(next.TLDRAW_SYNC_PORT).toBe('8444')

    // Saved legacy alias is dropped when overridden by canonical YINK_*.
    settings_write(file, { TLDRAW_SYNC_WAY_IN: '1' })
    expect(settings_collect({ YINK_WAY_IN: '0' }, data, file)).toEqual({
      BOARD_DATA_DIR: path.resolve(data),
      YINK_WAY_IN: '0',
    })

    // When both spellings are present in env, YINK_* wins regardless of key order.
    const dual = settings_collect({ YINK_WAY_IN: '0', TLDRAW_SYNC_WAY_IN: '1' }, data, file)
    expect(dual.YINK_WAY_IN).toBe('0')
    expect(dual.TLDRAW_SYNC_WAY_IN).toBe('0')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('settings_read refuses a regular file with a second hard link', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-settings-'))
  try {
    const file = path.join(root, 'settings.json')
    const second = path.join(root, 'second.json')
    settings_write(file, { YINK_PORT: '9999' })
    fs.linkSync(file, second)
    expect(settings_read(file)).toEqual({})
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('settings_write keeps saved settings when power goes after the rename', async () => {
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
  const calls = ['openSync', 'closeSync', 'fsyncSync', 'readSync', 'fstatSync',
    'writeFileSync', 'chmodSync', 'renameSync', 'rmSync', 'mkdirSync']
  const held = new Map<string, unknown>()
  for (const name of calls) {
    if (typeof real[name] === 'function') held.set(name, real[name])
    if (typeof sim[name] === 'function') real[name] = sim[name]
  }

  try {
    const directory = '/home/person/.tldraw-sync'
    const file = `${directory}/settings.json`
    const saved = {
      BOARD_DATA_DIR: '/home/person/boards',
      YINK_PORT: '8444',
      YINK_WAY_IN: '1',
    }
    files.make_folder(directory, 0o700, uid)
    settings_write(file, saved)
    expect(settings_read(file)).toEqual(saved)
    files.power_cut((bound) => (bound > 2 ? bound - 1 : 0))
    expect(settings_read(file)).toEqual(saved)
  } finally {
    for (const [name, call] of held) real[name] = call
  }
})
