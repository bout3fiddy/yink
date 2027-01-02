import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Terminal } from './install_terminal'
import { voice_answer, voice_ask, voice_text, voice_write, type KeyCheck } from './install_voice'

const key = 'sk-proj-abcdefghijklmnop_1234'

function typed(lines: (string | null)[]): Terminal & { shown: string; hiding: boolean[] } {
  const terminal = {
    shown: '',
    hiding: [] as boolean[],
    write: (text: string) => void (terminal.shown += text),
    line: () => (lines.length === 0 ? null : lines.shift()!),
    hidden: (on: boolean) => void terminal.hiding.push(on),
  }
  return terminal
}

const takes: KeyCheck = async (_, given) => given === key
const silent: KeyCheck = async () => null

test('a number, a name or Return chooses where to hear', () => {
  expect(voice_answer('')).toBe('here')
  expect(voice_answer('2')).toBe('openai')
  expect(voice_answer(' Groq ')).toBe('groq')
  expect(voice_answer('4')).toBeNull()
})

test('a service is kept with a key it takes, typed unseen', async () => {
  const terminal = typed(['2', key])
  expect(await voice_ask(terminal, takes)).toEqual({ hear: 'openai', key })
  expect(terminal.hiding).toEqual([true, false])
  expect(terminal.shown).not.toContain(key)
})

test('a refused key is asked again, and Return hears here instead', async () => {
  const terminal = typed(['3', 'gsk_refused_refused_refused', ''])
  expect(await voice_ask(terminal, takes)).toEqual({ hear: 'here' })
  expect(terminal.shown).toContain('Groq refused that key.')
})

test('a key the service could not be asked about is kept unchecked', async () => {
  const terminal = typed(['2', key])
  expect(await voice_ask(terminal, silent)).toEqual({ hear: 'openai', key })
  expect(terminal.shown).toContain('kept unchecked')
})

test('no answer hears here', async () => {
  expect(await voice_ask(typed([null]), takes)).toEqual({ hear: 'here' })
  expect(await voice_ask(typed(['9', '9', '9']), takes)).toEqual({ hear: 'here' })
})

test('voice.toml says where, and is readable only by its person', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'))
  try {
    const file = path.join(root, 'tldraw-sync', 'voice.toml')
    voice_write(file, { hear: 'groq', key })
    const text = fs.readFileSync(file, 'utf8')
    expect(text).toContain('hear = "groq"')
    expect(text).toContain(`key = "${key}"`)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(() => voice_write(file, { hear: 'here' })).toThrow()
    expect(voice_text({ hear: 'here' })).not.toContain('key =')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

import { Clock } from '../simulation/outside/clock'
import { Files } from '../simulation/outside/files'
import { FilesApi, type Caller } from '../simulation/outside/files_api'

const voice_saved_calls = ['readFileSync', 'statSync', 'writeFileSync', 'rmSync', 'openSync',
  'closeSync', 'fsyncSync', 'renameSync', 'mkdirSync', 'existsSync', 'lstatSync', 'fstatSync',
  'readSync']

function voice_after_power_cut(): string {
  const now_ms = 1_000_000
  const uid = 501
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
  const pack = fs as unknown as Record<string, unknown>
  const held = new Map<string, unknown>()
  const folder = '/home/agent/.config/tldraw-sync'
  const file = `${folder}/voice.toml`
  files.make_folder(folder, 0o700, uid)
  for (const name of voice_saved_calls) {
    if (typeof pack[name] === 'function') held.set(name, pack[name])
    if (typeof sim[name] === 'function') pack[name] = sim[name]
  }
  try {
    voice_write(file, { hear: 'groq', key })
    files.power_cut(() => 0)
  } finally {
    for (const [name, call] of held) pack[name] = call
  }
  try {
    return String((sim.readFileSync as (at: string, how: string) => string)(file, 'utf8'))
  } catch {
    return ''
  }
}

test('voice settings saved by install stay whole when the power goes', () => {
  const text = voice_after_power_cut()
  expect(text).toContain('hear = "groq"')
  expect(text).toContain(key)
})

test('switching voice.toml to here keeps the next recording from the old service', async () => {
  const { spawn } = await import('node:child_process')
  const net = await import('node:net')
  const repo = path.resolve(import.meta.dir, '../..')
  const dir = fs.realpathSync(fs.mkdtempSync('/tmp/voice-switch-'))
  const site = path.join(dir, 'site')
  const home = path.join(dir, 'ear')
  const config_dir = path.join(dir, 'config')
  const config = path.join(config_dir, 'tldraw-sync', 'voice.toml')
  const audio = path.join(dir, 'said.webm')
  fs.mkdirSync(path.join(site, 'faster_whisper'), { recursive: true })
  fs.mkdirSync(path.join(site, 'mlx_audio', 'stt'), { recursive: true })
  fs.mkdirSync(path.dirname(config), { recursive: true })
  fs.writeFileSync(path.join(site, 'numpy.py'), '')
  fs.writeFileSync(path.join(site, 'faster_whisper', '__init__.py'), '')
  fs.writeFileSync(path.join(site, 'faster_whisper', 'audio.py'),
    'def decode_audio(*a, **k):\n    return []\n')
  fs.writeFileSync(path.join(site, 'mlx_audio', '__init__.py'), '')
  fs.writeFileSync(path.join(site, 'mlx_audio', 'stt', '__init__.py'), '')
  fs.writeFileSync(path.join(site, 'mlx_audio', 'stt', 'utils.py'),
    'def load_audio(*a, **k):\n    return []\n')
  let uploads = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => (uploads++, new Response('remote words\n')),
  })
  fs.writeFileSync(config, `${voice_text({ hear: 'groq', key })}` +
    `url = "http://127.0.0.1:${server.port}/upload"\n`, { mode: 0o600 })
  fs.writeFileSync(audio, 'audio bytes', { mode: 0o600 })
  const daemon = spawn('python3', [path.join(repo, 'tools', 'hear.py'), '--ear'], {
    cwd: repo,
    env: { ...process.env, PYTHONPATH: site, XDG_CONFIG_HOME: config_dir,
      YINK_EAR_HOME: home, YINK_VOICE_CLEANUP: '0' },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  const exited = new Promise<void>((done) => daemon.on('close', () => done()))
  const ready = Promise.withResolvers<void>()
  let stderr = ''
  daemon.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk
    if (stderr.includes('ear: hearing groq')) ready.resolve()
  })
  daemon.on('close', () => ready.reject(new Error(stderr)))
  try {
    await ready.promise
    const temporary = `${config}.tmp`
    fs.writeFileSync(temporary, voice_text({ hear: 'here' }), { mode: 0o600 })
    fs.renameSync(temporary, config)
    const later = new Date(Date.now() + 60_000)
    fs.utimesSync(config, later, later)
    await new Promise<void>((done) => {
      const sock = net.createConnection({ path: path.join(home, 'ear.sock') })
      sock.setEncoding('utf8')
      sock.on('connect', () => sock.write(`${audio}\n`))
      sock.on('data', (chunk) => {
        if (chunk.includes('\n')) done()
      })
      sock.on('close', () => done())
      sock.on('error', () => done())
    })
    expect(uploads).toBe(0)
  } finally {
    daemon.kill('SIGKILL')
    await exited
    server.stop(true)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)

function mac_listeners_write(site: string): void {
  fs.mkdirSync(path.join(site, 'mlx'), { recursive: true })
  fs.mkdirSync(path.join(site, 'mlx_audio', 'stt'), { recursive: true })
  fs.writeFileSync(path.join(site, 'mlx', '__init__.py'), '')
  fs.writeFileSync(path.join(site, 'mlx', 'core.py'),
    'def set_cache_limit(*a):\n    pass\ndef clear_cache():\n    pass\n')
  fs.writeFileSync(path.join(site, 'mlx_audio', '__init__.py'), '')
  fs.writeFileSync(path.join(site, 'mlx_audio', 'stt', '__init__.py'), '')
  fs.writeFileSync(path.join(site, 'mlx_audio', 'stt', 'utils.py'),
    'def load_audio(*a, **k):\n    return []\ndef load_model(*a):\n    return None\n')
  fs.writeFileSync(path.join(site, 'numpy.py'),
    'float32 = float\ndef asarray(sound, **k):\n    return sound\n')
}

function ears_kill(home: string): void {
  if (process.platform === 'darwin') {
    const found = spawnSync('/usr/sbin/lsof', ['-t', path.join(home, 'ear.lock')])
    for (const pid of found.stdout.toString().split('\n').filter(Boolean)) {
      process.kill(Number(pid), 'SIGKILL')
    }
    return
  }
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    try {
      const environ = fs.readFileSync(`/proc/${entry}/environ`, 'utf8').split('\0')
      if (environ.includes(`YINK_EAR_HOME=${home}`)) process.kill(Number(entry), 'SIGKILL')
    } catch {}
  }
}

test('a repointed voice.toml link keeps the next recording off the old service', async () => {
  const { hearer_each } = await import('./listen_ear')
  const repo = path.resolve(import.meta.dir, '../..')
  const dir = fs.realpathSync(fs.mkdtempSync('/tmp/voice-link-'))
  const site = path.join(dir, 'site')
  const home = path.join(dir, 'ear')
  const config_dir = path.join(dir, 'config')
  const folder = path.join(config_dir, 'tldraw-sync')
  const config = path.join(folder, 'voice.toml')
  const audio = path.join(dir, 'said.webm')
  const script = path.join(dir, 'transcriber.sh')
  fs.mkdirSync(path.join(site, 'ctranslate2'), { recursive: true })
  fs.mkdirSync(path.join(site, 'faster_whisper'), { recursive: true })
  fs.mkdirSync(folder, { recursive: true })
  mac_listeners_write(site)
  fs.writeFileSync(path.join(site, 'ctranslate2', '__init__.py'),
    'def get_cuda_device_count():\n    return 0\n')
  fs.writeFileSync(path.join(site, 'faster_whisper', '__init__.py'),
    'class WhisperModel:\n    def __init__(self, *a, **k):\n        pass\n' +
      '    def transcribe(self, sound, **kw):\n        return [], None\n')
  fs.writeFileSync(path.join(site, 'faster_whisper', 'audio.py'),
    'def decode_audio(*a, **k):\n    return []\n')
  fs.writeFileSync(script, ['#!/bin/sh', `export XDG_CONFIG_HOME='${config_dir}'`,
    `export YINK_EAR_HOME='${home}'`, 'export YINK_VOICE_CLEANUP=0',
    `export PYTHONPATH='${site}'`,
    `exec python3 '${path.join(repo, 'tools', 'hear.py')}' "$@"`].join('\n') + '\n',
    { mode: 0o755 })
  let uploads = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => (uploads++, new Response('remote words\n')),
  })
  const when = new Date(1_600_000_000_000)
  const groq = `hear = "groq"\nkey = "${key}"\nurl = "http://127.0.0.1:${server.port}/upload"\n`
  fs.writeFileSync(path.join(folder, 'voice-groq.toml'), groq, { mode: 0o600 })
  fs.writeFileSync(path.join(folder, 'voice-here.toml'), 'hear = "here"\n', { mode: 0o600 })
  fs.utimesSync(path.join(folder, 'voice-groq.toml'), when, when)
  fs.utimesSync(path.join(folder, 'voice-here.toml'), when, when)
  fs.symlinkSync('voice-groq.toml', config)
  fs.writeFileSync(audio, 'audio bytes', { mode: 0o600 })
  const before_config = process.env.XDG_CONFIG_HOME
  const before_ear = process.env.YINK_EAR_HOME
  process.env.XDG_CONFIG_HOME = config_dir
  process.env.YINK_EAR_HOME = home
  try {
    const hear = hearer_each(script, new AbortController().signal)
    await hear(audio)
    fs.rmSync(config)
    fs.symlinkSync('voice-here.toml', config)
    await hear(audio)
    expect(uploads).toBe(1)
  } finally {
    ears_kill(home)
    server.stop(true)
    if (before_config === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before_config
    if (before_ear === undefined) delete process.env.YINK_EAR_HOME
    else process.env.YINK_EAR_HOME = before_ear
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)


test('legacy ear home heats the voice file so the running ear reloads', async () => {
  const { ear_refresh } = await import('./install_voice')
  const { spyOn: spy } = await import('bun:test')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-legacy-'))
  const ear_home = path.join(dir, 'ear')
  const fake_home = path.join(dir, 'home')
  const config_dir = path.join(dir, 'config')
  const folder = path.join(config_dir, 'tldraw-sync')
  const config = path.join(folder, 'voice.toml')
  fs.mkdirSync(ear_home, { recursive: true })
  fs.mkdirSync(fake_home, { recursive: true })
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(ear_home, 'ear.sock'), '')
  fs.writeFileSync(config, voice_text({ hear: 'groq', key }), { mode: 0o600 })
  const when = new Date(1_600_000_000_000)
  fs.utimesSync(config, when, when)
  const before_config = process.env.XDG_CONFIG_HOME
  const before_ear = process.env.TLDRAW_SYNC_EAR_HOME
  const before_yink = process.env.YINK_EAR_HOME
  process.env.XDG_CONFIG_HOME = config_dir
  delete process.env.YINK_EAR_HOME
  process.env.TLDRAW_SYNC_EAR_HOME = ear_home
  const homedir = spy(os, 'homedir').mockReturnValue(fake_home)
  try {
    ear_refresh()
    expect(fs.statSync(config).mtimeMs).toBeGreaterThan(when.getTime())
  } finally {
    homedir.mockRestore()
    if (before_config === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = before_config
    if (before_ear === undefined) delete process.env.TLDRAW_SYNC_EAR_HOME
    else process.env.TLDRAW_SYNC_EAR_HOME = before_ear
    if (before_yink === undefined) delete process.env.YINK_EAR_HOME
    else process.env.YINK_EAR_HOME = before_yink
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a terminal that cannot hide a key falls back before the key is read', async () => {
  const terminal = typed(['2', key])
  terminal.hidden = () => false
  const outcome = await voice_ask(terminal, takes).catch(() => null)
  expect(outcome).toEqual({ hear: 'here' })
  expect(terminal.shown).toContain('cannot hide a key')
  expect(terminal.shown).not.toContain(key)
})

test('echo is off before the key prompt is shown', async () => {
  const events: string[] = []
  const answers = ['2', key]
  const terminal = {
    write: (text: string) => void events.push(`write:${text}`),
    line: () => (answers.length === 0 ? null : answers.shift()!),
    hidden: (on: boolean) => {
      events.push(`hidden:${on}`)
      return true
    },
  }
  expect(await voice_ask(terminal, takes)).toEqual({ hear: 'openai', key })
  const hidden = events.indexOf('hidden:true')
  const prompt = events.findIndex((event) => event.startsWith('write:Paste your'))
  expect(hidden).toBeGreaterThanOrEqual(0)
  expect(prompt).toBeGreaterThan(hidden)
  expect(events.indexOf('hidden:false')).toBeGreaterThan(prompt)
})

test('a key pasted while the service judges an earlier one stays hidden', async () => {
  const key_first = 'sk-proj-aaaaaaaaaaaaaaaa_1111'
  const key_second = 'sk-proj-bbbbbbbbbbbbbbbb_2222'
  const lines = ['2', key_first]
  let echo = true
  let shown = ''
  const terminal: Terminal = {
    write: (text: string) => void (shown += text),
    line: () => (lines.length === 0 ? null : lines.shift()!),
    hidden: (on: boolean) => {
      echo = !on
      return true
    },
  }
  const paste = (text: string) => {
    if (echo) shown += text
    lines.push(text)
  }
  const check: KeyCheck = async (_hear, given) => {
    if (given === key_first) {
      paste(key_second)
      return false
    }
    return given === key_second
  }
  expect(await voice_ask(terminal, check)).toEqual({ hear: 'openai', key: key_second })
  expect(shown).not.toContain(key_second)
})
