import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agents_config_path } from '../server/agents_config'
import { install_main } from './install'

async function with_install_home(
  agents: string | null,
  run: () => Promise<number>,
): Promise<{ code: number | null; stderr: string }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-test-'))
  const config = path.join(root, 'config')
  const data = path.join(root, 'data')
  fs.mkdirSync(path.join(config, 'tldraw-sync'), { recursive: true, mode: 0o700 })
  fs.mkdirSync(data, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(config, 'tldraw-sync', 'voice.toml'), 'hear = "here"\n', {
    mode: 0o600,
  })
  fs.writeFileSync(path.join(data, 'https.name'), 'not json\n', { mode: 0o600 })
  const saved = {
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    BOARD_DATA_DIR: process.env.BOARD_DATA_DIR,
  }
  process.env.XDG_CONFIG_HOME = config
  process.env.BOARD_DATA_DIR = data
  if (agents !== null) fs.writeFileSync(agents_config_path(), agents, { mode: 0o600 })
  const said: string[] = []
  const write = process.stderr.write
  process.stderr.write = ((chunk: unknown) => {
    said.push(String(chunk))
    return true
  }) as typeof process.stderr.write

  try {
    return { code: await run(), stderr: said.join('') }
  } finally {
    process.stderr.write = write
    if (saved.XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = saved.XDG_CONFIG_HOME
    if (saved.BOARD_DATA_DIR === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = saved.BOARD_DATA_DIR
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('an agents file that names no agents is reported, never a fall-over', async () => {
  for (const kept of ['', '# nothing but a comment\n']) {
    let thrown: unknown = null
    let code: number | null = null
    let stderr: string | null = null
    try {
      const out = await with_install_home(kept, () => install_main(['--permissions', 'ask']))
      code = out.code
      stderr = out.stderr
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeNull()
    expect(code).toBe(1)
    expect(stderr).toContain('agents_config')
  }
})

test('a first install writes the default agents file', async () => {
  let written = ''
  const out = await with_install_home(null, async () => {
    const code = await install_main(['--permissions', 'ask'])
    written = fs.readFileSync(agents_config_path(), 'utf8')
    return code
  })
  expect(written).toContain('[Claude]')
  expect(out.code).toBe(1)
})

test('install finds uv in the home local bin off PATH', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-uv-')))
  const home = path.join(root, 'home')
  const config = path.join(root, 'config')
  const data = path.join(root, 'data')
  const bin = path.join(root, 'bin')
  const uv = path.join(home, '.local', 'bin', 'uv')
  fs.mkdirSync(path.dirname(uv), { recursive: true, mode: 0o700 })
  fs.mkdirSync(path.join(config, 'tldraw-sync'), { recursive: true, mode: 0o700 })
  fs.mkdirSync(data, { recursive: true, mode: 0o700 })
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(uv, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  fs.writeFileSync(path.join(data, 'https.name'), 'not json\n', { mode: 0o600 })
  const saved = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    BOARD_DATA_DIR: process.env.BOARD_DATA_DIR,
  }
  process.env.HOME = home
  process.env.PATH = bin
  process.env.XDG_CONFIG_HOME = config
  process.env.BOARD_DATA_DIR = data
  const write = process.stderr.write
  process.stderr.write = (() => true) as typeof process.stderr.write
  try {
    await install_main(['--permissions', 'ask', '--voice', 'here'])
    const written = fs.readFileSync(agents_config_path(), 'utf8')
    expect(written).toContain(path.join('tools', 'hear.py'))
    expect(fs.existsSync(path.join(config, 'tldraw-sync', 'voice.toml'))).toBe(true)
  } finally {
    process.stderr.write = write
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an install folder is written so the agents file still reads back', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-folder-')))
  const home = path.join(root, 'agent-home')
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const saved = { HOME: process.env.HOME }
  process.env.HOME = home

  try {
    for (const folder of [path.join(root, 'agent-home2'), '.']) {
      const agents_read = (await import('../server/agents_config')).agents_read
      const seen: { read: ReturnType<typeof agents_read> } = { read: { error: 'unread' } }
      const out = await with_install_home(null, async () => {
        const code = await install_main(['--permissions', 'ask', '--folder', folder])
        seen.read = agents_read(agents_config_path())
        return code
      })
      expect(out.code).toBe(1)
      expect(Array.isArray(seen.read)).toBe(true)

      if (Array.isArray(seen.read)) {
        expect(seen.read.length).toBeGreaterThan(0)
        expect(
          seen.read.every((agent) => agent.folder.startsWith('~') || path.isAbsolute(agent.folder)),
        ).toBe(true)
      }
    }
  } finally {
    if (saved.HOME === undefined) delete process.env.HOME
    else process.env.HOME = saved.HOME
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an unpair whose reply is lost says to check before trying again', async () => {
  const http = await import('node:http')
  const { unpair_main } = await import('./install')
  const run = async (mode: 'cut' | 'destroy') => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-unpair-test-')))
    const data = path.join(root, 'data')
    fs.mkdirSync(data, { mode: 0o700 })
    fs.writeFileSync(path.join(data, 'whiteboard.key'), 'a'.repeat(64), { mode: 0o600 })
    let port = 0
    const server = http.createServer((request, response) => {
      if (new URL(request.url!, 'http://127.0.0.1').pathname === '/api/status') {
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({ app: 'tldraw-sync', pid: process.pid, port, session: null }))
        return
      }
      request.resume()
      request.on('end', () => {
        if (mode === 'destroy') return response.destroy()
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end('{"status":')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as { port: number }).port
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    const saved = process.env.BOARD_DATA_DIR
    process.env.BOARD_DATA_DIR = data
    const said: string[] = []
    const write = process.stderr.write
    process.stderr.write = ((chunk: unknown) => (said.push(String(chunk)), true)) as typeof write
    try {
      let thrown: unknown = null
      let code: number | null = null
      try {
        code = await unpair_main()
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeNull()
      expect(code).toBe(1)
      return said.join('')
    } finally {
      process.stderr.write = write
      if (saved === undefined) delete process.env.BOARD_DATA_DIR
      else process.env.BOARD_DATA_DIR = saved
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
  for (const mode of ['cut', 'destroy'] as const) {
    const stderr = await run(mode)
    expect(stderr).toMatch(/may already be saved/i)
    expect(stderr).toMatch(/check .*before trying again/i)
  }
})

test('a pair reply with a malformed code says a code may already have been made', async () => {
  const http = await import('node:http')
  const { pair_main } = await import('./install')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-pair-test-')))
  const data = path.join(root, 'data')
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), 'a'.repeat(64), { mode: 0o600 })
  let port = 0
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url!, 'http://127.0.0.1').pathname
    if (pathname === '/api/status') {
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          app: 'tldraw-sync',
          pid: process.pid,
          port,
          session: null,
          draw_url: `http://127.0.0.1:${port}/`,
        }),
      )
      return
    }
    request.resume()
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ code: 'a'.repeat(16) }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
  const saved = process.env.BOARD_DATA_DIR
  process.env.BOARD_DATA_DIR = data
  const said: string[] = []
  const write = process.stderr.write
  process.stderr.write = ((chunk: unknown) => (said.push(String(chunk)), true)) as typeof write
  try {
    let thrown: unknown = null
    let code: number | null = null
    try {
      code = await pair_main()
    } catch (error) {
      thrown = error
    }
    const stderr = said.join('')
    expect(thrown).toBeNull()
    expect(code).toBe(1)
    expect(stderr).toMatch(/may already have been made/i)
  } finally {
    process.stderr.write = write
    if (saved === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = saved
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('pair whose code reply is lost says to check before trying again', async () => {
  const http = await import('node:http')
  const { pair_main } = await import('./install')
  const run = async (mode: 'cut' | 'destroy') => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-pair-test-')))
    const data = path.join(root, 'data')
    fs.mkdirSync(data, { mode: 0o700 })
    fs.writeFileSync(path.join(data, 'whiteboard.key'), 'a'.repeat(64), { mode: 0o600 })
    let port = 0
    let asked = false
    const server = http.createServer((request, response) => {
      const url = new URL(request.url!, 'http://127.0.0.1')
      if (url.pathname === '/api/status') {
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({ app: 'tldraw-sync', pid: process.pid, port, session: null }))
        return
      }
      request.resume()
      request.on('end', () => {
        asked = true
        if (mode === 'destroy') return response.destroy()
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end('{"code":')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as { port: number }).port
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    const saved = process.env.BOARD_DATA_DIR
    process.env.BOARD_DATA_DIR = data
    const said: string[] = []
    const write = process.stderr.write
    process.stderr.write = ((chunk: unknown) => (said.push(String(chunk)), true)) as typeof write
    try {
      let thrown: unknown = null
      let code: number | null = null
      try {
        code = await pair_main()
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeNull()
      expect(code).toBe(1)
      expect(asked).toBe(true)
      return said.join('')
    } finally {
      process.stderr.write = write
      if (saved === undefined) delete process.env.BOARD_DATA_DIR
      else process.env.BOARD_DATA_DIR = saved
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
  for (const mode of ['cut', 'destroy'] as const) {
    const stderr = await run(mode)
    expect(stderr).toMatch(/may already be saved/i)
    expect(stderr).toMatch(/check .*before trying again/i)
  }
})

test('a bad install option names its cause and how to recover', async () => {
  const cases = [
    ['--permissions', 'ask', '--bogus'],
    ['--permissions', 'ask', '--folder'],
    ['--permissions', 'sometimes'],
    ['--voice', 'openai'],
  ]
  for (const args of cases) {
    const out = await with_install_home(null, () => install_main(args))
    expect(out.code).toBe(1)
    expect(out.stderr).toContain('Next: see yink install --help')
    if (args.includes('--bogus') || args.includes('--folder') || args.includes('--voice')) {
      expect(out.stderr).not.toContain('--permissions is one of')
    }
  }
})

test('pair and unpair name a board process that holds the folder without answering', async () => {
  const net = await import('node:net')
  const { process_is_board } = await import('../server/server_state')
  const { board_find } = await import('./board_client')
  const { pair_main, unpair_main } = await import('./install')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-stuck-')))
  const data = path.join(root, 'data')
  fs.mkdirSync(data, { mode: 0o700 })
  const script = path.join(root, 'yink.mjs')
  fs.writeFileSync(script, 'setInterval(() => {}, 1000)\n')
  const child = Bun.spawn([process.execPath, script, 'serve'], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  })
  for (let tries = 0; tries < 100 && !process_is_board(child.pid); tries++) await Bun.sleep(10)
  const server = net.createServer((socket) => socket.destroy())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: child.pid, port }), {
    mode: 0o600,
  })
  const saved = process.env.BOARD_DATA_DIR
  process.env.BOARD_DATA_DIR = data
  const said: string[] = []
  const write = process.stderr.write
  process.stderr.write = ((chunk: unknown) => (said.push(String(chunk)), true)) as typeof write
  try {
    expect((await board_find(data)).kind).toBe('not_responding')
    for (const run of [pair_main, unpair_main]) {
      said.length = 0
      expect(await run()).toBe(1)
      expect(said.join('')).toContain(String(child.pid))
      expect(said.join('')).toContain('Stop process')
    }
  } finally {
    process.stderr.write = write
    if (saved === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = saved
    child.kill()
    await child.exited
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('install, pair and unpair --json report a missing board as one JSON failure', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-json-')))
  const config = path.join(root, 'config')
  const config_dir = path.join(config, 'tldraw-sync')
  const data = path.join(root, 'data')
  fs.mkdirSync(config_dir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(
    path.join(config_dir, 'agents.toml'),
    '[Claude]\nstart = "sh"\npermissions = "ask"\nfolder = "~"\n',
    { mode: 0o600 },
  )
  fs.writeFileSync(path.join(config_dir, 'voice.toml'), 'hear = "here"\n', { mode: 0o600 })
  fs.writeFileSync(
    path.join(data, 'https.name'),
    `${JSON.stringify({ name: 'abcdefghijkl.yink.app', secret: 'a'.repeat(64) })}\n`,
    { mode: 0o600 },
  )

  try {
    for (const command of ['install', 'pair', 'unpair']) {
      const child = Bun.spawn(
        [process.execPath, path.join(import.meta.dir, 'main.ts'), command, '--json'],
        {
          env: {
            ...process.env,
            HOME: root,
            XDG_CONFIG_HOME: config,
            BOARD_DATA_DIR: data,
            PATH: '/usr/bin:/bin',
          },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )
      const stdout = await new Response(child.stdout).text()
      const code = await child.exited
      let printed: unknown = null
      try {
        printed = JSON.parse(stdout)
      } catch {}
      expect(printed).toMatchObject({
        status: 'failure',
        code: 'not_running',
        next_action: { action: 'run', command: 'yink start' },
      })
      expect(code).not.toBe(0)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an install whose voice settings cannot be saved still reports it and pairs', async () => {
  const bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-bin-')))
  fs.writeFileSync(path.join(bin, 'uv'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const saved_path = process.env.PATH
  const said: string[] = []
  const out_write = process.stdout.write
  let threw = false
  try {
    const out = await with_install_home(
      '[Claude]\nstart = "sh"\npermissions = "ask"\nfolder = "~"\n',
      async () => {
        const folder = path.join(process.env.XDG_CONFIG_HOME!, 'tldraw-sync')
        fs.rmSync(path.join(folder, 'voice.toml'))
        fs.chmodSync(folder, 0o500)
        process.env.PATH = `${bin}:/usr/bin:/bin`
        process.stdout.write = ((chunk: unknown) => (
          said.push(String(chunk)),
          true
        )) as typeof out_write
        try {
          try {
            return await install_main(['--permissions', 'ask', '--voice', 'here'])
          } catch {
            threw = true
            return 1
          }
        } finally {
          process.stdout.write = out_write
          process.env.PATH = saved_path
          fs.chmodSync(folder, 0o700)
        }
      },
    )
    expect(threw).toBe(false)
    expect(out.code).toBe(1)
    expect(said.join('').toLowerCase()).toContain('voice')
    expect(said.join('')).toContain('writable')
    expect(out.stderr).toContain('The board is not running.')
  } finally {
    process.env.PATH = saved_path
    fs.rmSync(bin, { recursive: true, force: true })
  }
})

test('a first install whose agents file cannot be saved reports its cause', async () => {
  let threw = false
  const out = await with_install_home(null, async () => {
    const folder = path.join(process.env.XDG_CONFIG_HOME!, 'tldraw-sync')
    fs.chmodSync(folder, 0o500)
    try {
      try {
        return await install_main(['--permissions', 'ask'])
      } catch {
        threw = true
        return 1
      }
    } finally {
      fs.chmodSync(folder, 0o700)
    }
  })
  expect(threw).toBe(false)
  expect(out.code).toBe(1)
  expect(out.stderr).toContain('agents_config')
  expect(out.stderr).toContain('writable')
})

test('a malformed agents file names the file and how to repair it', async () => {
  for (const kept of ['not toml [\n', '[Claude]\nstart = ""\n']) {
    const out = await with_install_home(kept, () => install_main(['--permissions', 'ask']))
    expect(out.code).toBe(1)
    expect(out.stderr).toContain('agents.toml')
    expect(out.stderr).toMatch(/edit or delete .*agents\.toml/i)
  }
})

test('pair and unpair name a storage failure instead of an unconfirmed save', async () => {
  const http = await import('node:http')
  const { json_error } = await import('../server/http_body')
  const { pair_main, unpair_main } = await import('./install')
  const refusal = json_error(
    503,
    'storage_failure',
    'Cannot write devices.registry. Check storage and retry.',
  )
  const refusal_text = await refusal.text()

  for (const run of [
    { pathname: '/api/devices/forget', main: unpair_main },
    { pathname: '/api/devices/code', main: pair_main },
  ]) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-storage-failure-')))
    const data = path.join(root, 'data')
    fs.mkdirSync(data, { mode: 0o700 })
    fs.writeFileSync(path.join(data, 'whiteboard.key'), 'a'.repeat(64), { mode: 0o600 })
    let port = 0
    const server = http.createServer((request, response) => {
      const pathname = new URL(request.url!, 'http://127.0.0.1').pathname
      if (pathname === '/api/status') {
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({ app: 'tldraw-sync', pid: process.pid, port, session: null }))
        return
      }
      request.resume()
      request.on('end', () => {
        response.writeHead(refusal.status, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        response.end(refusal_text)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as { port: number }).port
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    const saved = process.env.BOARD_DATA_DIR
    process.env.BOARD_DATA_DIR = data
    const said: string[] = []
    const write = process.stderr.write
    process.stderr.write = ((chunk: unknown) => (said.push(String(chunk)), true)) as typeof write
    try {
      let thrown: unknown = null
      let code: number | null = null
      try {
        code = await run.main()
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeNull()
      expect(code).toBe(1)
      expect(said.join('')).toMatch(/storage|devices\.registry/i)
    } finally {
      process.stderr.write = write
      if (saved === undefined) delete process.env.BOARD_DATA_DIR
      else process.env.BOARD_DATA_DIR = saved
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
})

test('a first install refuses a linked config folder without writing outside', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-link-')))
  const config = path.join(root, 'config')
  const outside = path.join(root, 'outside')
  fs.mkdirSync(config, { mode: 0o700 })
  fs.mkdirSync(outside, { mode: 0o700 })
  fs.symlinkSync(outside, path.join(config, 'tldraw-sync'), 'dir')
  const saved = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = config
  try {
    expect(await install_main(['--permissions', 'never-ask'])).toBe(1)
    expect(fs.readdirSync(outside)).toEqual([])
  } finally {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = saved
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('install ignores a working folder local bin when HOME is empty', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'install-empty-home-')))
  const work = path.join(root, 'work')
  const config = path.join(root, 'config')
  const data = path.join(root, 'data')
  const bin = path.join(root, 'bin')
  const fake_uv = path.join(work, '.local', 'bin', 'uv')
  fs.mkdirSync(path.join(work, '.local', 'bin'), { recursive: true, mode: 0o700 })
  fs.mkdirSync(path.join(config, 'tldraw-sync'), { recursive: true, mode: 0o700 })
  fs.mkdirSync(data, { mode: 0o700 })
  fs.mkdirSync(bin, { mode: 0o700 })
  fs.writeFileSync(fake_uv, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  fs.writeFileSync(path.join(data, 'https.name'), 'not json\n', { mode: 0o600 })
  const saved = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    BOARD_DATA_DIR: process.env.BOARD_DATA_DIR,
  }
  const here = process.cwd()
  const out_write = process.stdout.write
  const err_write = process.stderr.write
  process.env.HOME = ''
  process.env.PATH = bin
  process.env.XDG_CONFIG_HOME = config
  process.env.BOARD_DATA_DIR = data
  process.stdout.write = (() => true) as typeof out_write
  process.stderr.write = (() => true) as typeof err_write
  process.chdir(work)
  try {
    await install_main(['--permissions', 'ask'])
    const written = fs.readFileSync(agents_config_path(), 'utf8')
    expect(written).not.toContain('transcriber =')
  } finally {
    process.chdir(here)
    process.stdout.write = out_write
    process.stderr.write = err_write
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})
