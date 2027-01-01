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

    settings_write(file, { TLDRAW_SYNC_WAY_IN: '1' })
    expect(settings_collect({ YINK_WAY_IN: '0' }, data, file)).toEqual({
      BOARD_DATA_DIR: path.resolve(data),
      YINK_WAY_IN: '0',
    })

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

test('settings_write refuses to replace a settings file it cannot read', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-settings-refused-'))
  try {
    const file = path.join(root, settings_file_name)
    const backup = path.join(root, 'settings.backup.json')
    const boards = path.join(root, 'my boards')
    const saved = { BOARD_DATA_DIR: boards, YINK_PORT: '8444', YINK_VOICE_KEY: 'sk-voice' }
    settings_write(file, saved)
    fs.linkSync(file, backup)
    expect(settings_read(file)).toEqual({})
    expect(() => settings_write(file, settings_collect({}, root, file))).toThrow(
      'The settings file could not be read, so it was left unchanged.',
    )
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(saved)
    expect(JSON.parse(fs.readFileSync(backup, 'utf8'))).toEqual(saved)

    const linked = path.join(root, 'linked.json')
    const target = path.join(root, 'target.json')
    settings_write(target, saved)
    fs.symlinkSync(target, linked)
    expect(() => settings_write(linked, settings_collect({}, root, linked))).toThrow(
      'The settings file could not be read, so it was left unchanged.',
    )
    expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual(saved)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('settings use sweeps dead process partial files but keeps live and foreign ones', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-settings-'))
  try {
    const file = path.join(root, settings_file_name)
    const dead = path.join(root, `${settings_file_name}.999999.partial`)
    const live = path.join(root, `${settings_file_name}.${process.pid}.partial`)
    const foreign = path.join(root, `other.json.999999.partial`)
    for (const at of [dead, live, foreign]) {
      fs.writeFileSync(at, JSON.stringify({ YINK_VOICE_KEY: 'sk-voice' }), { mode: 0o600 })
    }

    settings_read(file)
    expect(fs.existsSync(dead)).toBe(false)
    expect(fs.existsSync(live)).toBe(true)
    expect(fs.existsSync(foreign)).toBe(true)

    settings_write(file, { YINK_PORT: '8444' })
    expect(settings_read(file)).toEqual({ YINK_PORT: '8444' })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an empty YINK_SETTINGS still reads the install settings file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-settings-'))
  try {
    settings_write(path.join(root, settings_file_name), { YINK_WAY_IN: '1' })
    const env: NodeJS.ProcessEnv = { YINK_SETTINGS: '' }
    yink_env(env, root)
    expect(env.YINK_WAY_IN).toBe('1')
    expect(env.TLDRAW_SYNC_WAY_IN).toBe('1')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('empty environment values do not erase saved settings', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-empty-setting-')))
  try {
    fs.chmodSync(root, 0o700)
    const file = path.join(root, settings_file_name)
    const data = path.join(root, 'data')
    settings_write(file, { YINK_PORT: '8444', YINK_VOICE_KEY: 'sk-proj-abcdefghijklmnop_1234' })
    const collected = settings_collect({ YINK_PORT: '', YINK_VOICE_KEY: '' }, data, file)
    expect(collected.YINK_PORT).toBe('8444')
    expect(collected.YINK_VOICE_KEY).toBe('sk-proj-abcdefghijklmnop_1234')
    settings_write(file, collected)
    expect(settings_read(file)).toMatchObject({
      YINK_PORT: '8444',
      YINK_VOICE_KEY: 'sk-proj-abcdefghijklmnop_1234',
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('settings_write refuses a linked settings folder without touching outside', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-settings-link-')))
  try {
    const outside = path.join(root, 'outside')
    const linked = path.join(root, 'linked')
    const partial = path.join(outside, `${settings_file_name}.999999999.partial`)
    fs.mkdirSync(outside, { mode: 0o700 })
    fs.chmodSync(outside, 0o755)
    fs.writeFileSync(partial, 'outside partial', { mode: 0o600 })
    fs.symlinkSync(outside, linked, 'dir')

    expect(() => settings_write(
      path.join(linked, settings_file_name),
      { YINK_VOICE_KEY: 'sk-test-0123456789' },
    )).toThrow()
    expect(fs.existsSync(path.join(outside, settings_file_name))).toBe(false)
    expect(fs.existsSync(partial)).toBe(true)
    expect(fs.statSync(outside).mode & 0o777).toBe(0o755)

    const missing = path.join(root, 'gone')
    expect(() => settings_write(path.join(missing, settings_file_name), { YINK_PORT: '8444' }))
      .toThrow()
    expect(fs.existsSync(missing)).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a request without a Host header reaches the route on every runtime', async () => {
  const net = await import('node:net')
  const { serve } = await import('./serve')
  const { serve_node } = await import('./serve_node')
  const options = () => ({
    port: 0,
    hostname: '127.0.0.1',
    max_body_bytes: 1024,
    fetch(request: Request) {
      const url = URL.parse(request.url)
      if (url === null || !url.pathname.startsWith('/')) {
        return new Response('Bad request.', { status: 400 })
      }
      return new Response(url.pathname, { status: 200 })
    },
    websocket: { max_message_bytes: 1024, open() {}, message() {}, close() {} },
  })
  const answer = async (server: Awaited<ReturnType<typeof serve>>) => {
    try {
      const said = await new Promise<string>((resolve) => {
        const socket = net.connect(server.port, '127.0.0.1', () =>
          socket.write('GET /echo HTTP/1.0\r\n\r\n'),
        )
        let text = ''
        const done = () => {
          clearTimeout(timer)
          socket.destroy()
          resolve(text)
        }
        const timer = setTimeout(done, 1000)
        socket.on('data', (chunk) => {
          text += chunk.toString('latin1')
          if (text.includes('Bad request.')) done()
        })
        socket.on('error', done)
        socket.on('close', done)
      })
      const [head = '', ...rest] = said.split('\r\n\r\n')
      return { status: head.split('\r\n')[0] ?? '', body: rest.join('\r\n\r\n') }
    } finally {
      await server.stop(true)
    }
  }
  const node = await answer(await serve_node<null>(options()))
  const bun = await answer(await serve<null>(options()))
  expect(node).toEqual({ status: 'HTTP/1.1 200 OK', body: '/echo' })
  expect(bun).toEqual(node)
}, 10_000)

test('an Upgrade other than websocket is refused on every runtime', async () => {
  const net = await import('node:net')
  const { serve } = await import('./serve')
  const { serve_node } = await import('./serve_node')
  const options = () => ({
    port: 0,
    hostname: '127.0.0.1',
    max_body_bytes: 1024,
    fetch() {
      return new Response('ok')
    },
    websocket: { max_message_bytes: 1024, open() {}, message() {}, close() {} },
  })
  const status = async (server: Awaited<ReturnType<typeof serve>>) => {
    try {
      return await new Promise<string>((resolve) => {
        const socket = net.connect(server.port, '127.0.0.1', () => {
          socket.write([
            'GET /x HTTP/1.1',
            'Host: 127.0.0.1',
            'Connection: Upgrade, close',
            'Upgrade: h2c-not',
            '',
            '',
          ].join('\r\n'))
        })
        let said = ''
        const done = () => {
          clearTimeout(timer)
          socket.destroy()
          resolve(said.split('\r\n')[0] ?? '')
        }
        const timer = setTimeout(done, 1000)
        socket.on('data', (chunk) => {
          said += chunk.toString('latin1')
          if (said.includes('\r\n')) done()
        })
        socket.on('error', done)
        socket.on('close', done)
      })
    } finally {
      await server.stop(true)
    }
  }
  const node = await status(await serve_node<null>(options()))
  const bun = await status(await serve<null>(options()))
  expect(node).toBe('HTTP/1.1 400 Bad Request')
  expect(bun).toBe(node)
}, 10_000)
