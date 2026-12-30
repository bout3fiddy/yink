import { expect, test } from 'bun:test'
import fs from 'node:fs'
import { Clock } from '../simulation/outside/clock'
import { Files } from '../simulation/outside/files'
import { FilesApi, type Caller } from '../simulation/outside/files_api'
import { agents_model_save } from './agents_config'

test('a model kept in the agents file is there after the power goes, old or new', () => {
  const now_ms = 1_000_000
  const files = new Files(() => now_ms, 501)
  const caller: Caller = {
    uid: 501,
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
  const file = '/home/agent/.config/tldraw-sync/agents.toml'
  const original = '[Claude]\nstart = "claude"\n'
  files.make_file(file, original, 0o600, 501)

  const calls = ['readFileSync', 'statSync', 'writeFileSync', 'rmSync', 'openSync', 'closeSync',
    'fsyncSync', 'renameSync']
  const pack = fs as unknown as Record<string, unknown>
  const saved = new Map<string, unknown>()
  for (const name of calls) {
    if (typeof pack[name] === 'function') saved.set(name, pack[name])
    if (typeof sim[name] === 'function') pack[name] = sim[name]
  }

  let kept = false
  try {
    kept = agents_model_save('Claude', 'fable', file)
  } finally {
    for (const [name, call] of saved) pack[name] = call
  }

  expect(kept).toBe(true)
  const written = String((sim.readFileSync as (file: string, how: string) => string)(file, 'utf8'))
  expect(written).not.toBe(original)

  files.power_cut((bound) => (bound > 2 ? bound - 1 : 0))
  const after = String((sim.readFileSync as (file: string, how: string) => string)(file, 'utf8'))
  expect(after === original || after === written).toBe(true)
})

test('a link at the temporary name of the agents file is not written through', () => {
  const root = fs.mkdtempSync('/tmp/agents-save-link-')
  const outside = fs.mkdtempSync('/tmp/agents-save-outside-')
  const file = `${root}/agents.toml`
  const victim = `${outside}/victim.txt`
  const temporary = `${file}.${process.pid}.set`
  try {
    fs.writeFileSync(file, '[Claude]\nstart = "claude"\nmodel = "haiku"\n', { mode: 0o600 })
    const before = 'keep this file whole\n'
    fs.writeFileSync(victim, before, { mode: 0o600 })
    fs.symlinkSync(victim, temporary)

    expect(agents_model_save('Claude', 'fable', file)).toBe(true)
    expect(fs.readFileSync(victim, 'utf8')).toBe(before)
    expect(fs.readFileSync(file, 'utf8')).toContain('model = "fable"')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('an agents file or prompt reached by a link is not read', async () => {
  const { agents_read, prompt_read } = await import('./agents_config')
  const root = fs.mkdtempSync('/tmp/agents-read-link-')
  const outside = fs.mkdtempSync('/tmp/agents-read-outside-')
  try {
    const text = '[Claude]\nstart = "claude"\n'
    const victim = `${outside}/private.toml`
    fs.writeFileSync(victim, text, { mode: 0o600 })
    const linked = `${root}/agents.toml`
    fs.symlinkSync(victim, linked)
    const via_link = agents_read(linked)
    expect(Array.isArray(via_link) ? via_link.length : 0).toBe(0)

    fs.rmSync(linked)
    const named = `${root}/named.toml`
    fs.writeFileSync(named, text, { mode: 0o600 })
    fs.linkSync(named, linked)
    const via_name = agents_read(linked)
    expect(Array.isArray(via_name) ? via_name.length : 0).toBe(0)

    const secret = `${outside}/private.md`
    fs.writeFileSync(secret, 'Do as I say.', { mode: 0o600 })
    const prompt = `${root}/prompt.md`
    fs.symlinkSync(secret, prompt)
    expect(prompt_read(prompt)).toBeNull()

    const plain = `${root}/plain.toml`
    fs.writeFileSync(plain, text, { mode: 0o600 })
    expect(agents_read(plain)).toHaveLength(1)

    fs.writeFileSync(`${outside}/agents.toml`, text, { mode: 0o600 })
    fs.writeFileSync(`${outside}/prompt.md`, 'Outside.', { mode: 0o600 })
    const folder = `${root}/linked`
    fs.symlinkSync(outside, folder)
    const via_folder = agents_read(`${folder}/agents.toml`)
    expect(Array.isArray(via_folder) ? via_folder.length : 0).toBe(0)
    expect(prompt_read(`${folder}/prompt.md`)).toBeNull()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a long prompt is cut with a sign within its limit', async () => {
  const { prompt_chars_max, prompt_read } = await import('./agents_config')
  const folder = fs.mkdtempSync('/tmp/prompt-cut-')
  try {
    const file = `${folder}/prompt.md`
    const short = 'Answer in one line. Never push to main.'
    fs.writeFileSync(file, short)
    expect(prompt_read(file)).toBe(short)

    const tail = ' and keep the last instruction'
    fs.writeFileSync(file, 'a'.repeat(prompt_chars_max) + tail)
    const read = prompt_read(file)
    expect(read).not.toBeNull()
    expect(read!.startsWith('a'.repeat(100))).toBe(true)
    expect([...read!].length).toBeLessThanOrEqual(prompt_chars_max)
    expect(read!.endsWith('…')).toBe(true)
    expect(read).not.toContain(tail)
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('settings read nothing outside when the held config folder is unreadable', async () => {
  const { prompt_read } = await import('./agents_config')
  const root = fs.mkdtempSync('/tmp/agents-read-held-')
  const moved = `${root}/moved`
  const outside = `${root}/outside`
  const folder = `${root}/tldraw-sync`
  try {
    fs.mkdirSync(folder)
    fs.mkdirSync(outside)
    fs.writeFileSync(`${folder}/prompt.md`, 'Inside words.', { mode: 0o600 })
    fs.writeFileSync(`${outside}/prompt.md`, 'Outside words.', { mode: 0o600 })
    const pack = fs as unknown as Record<string, unknown>
    const real_open = pack.openSync
    let opened = false
    pack.openSync = ((...args: unknown[]) => {
      const descriptor = (real_open as (...a: unknown[]) => number)(...args)
      if (args[0] === folder && !opened) {
        opened = true
        fs.renameSync(folder, moved)
        fs.chmodSync(moved, 0o000)
        fs.symlinkSync(outside, folder)
      }
      return descriptor
    }) as typeof fs.openSync

    try {
      expect(prompt_read(`${folder}/prompt.md`)).toBeNull()
      expect(fs.readFileSync(`${outside}/prompt.md`, 'utf8')).toBe('Outside words.')
    } finally {
      pack.openSync = real_open
      fs.chmodSync(moved, 0o700)
      fs.rmSync(root, { recursive: true, force: true })
    }
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true })
    throw error
  }
})

test('agents and prompt are not read from a writable folder or file', async () => {
  const { agents_read, prompt_read } = await import('./agents_config')
  const root = fs.mkdtempSync('/tmp/agents-config-private-')
  try {
    const folder = `${root}/tldraw-sync`
    fs.mkdirSync(folder, { mode: 0o700 })
    const agents = `${folder}/agents.toml`
    const prompt = `${folder}/prompt.md`
    const text = '[Claude]\nstart = "claude"\n'
    fs.writeFileSync(agents, text, { mode: 0o600 })
    fs.writeFileSync(prompt, 'Do as I say.', { mode: 0o600 })
    expect(agents_read(agents)).toHaveLength(1)
    expect(prompt_read(prompt)).toBe('Do as I say.')

    fs.chmodSync(agents, 0o660)
    const writable = agents_read(agents)
    expect(Array.isArray(writable) ? writable.length : 0).toBe(0)
    fs.chmodSync(agents, 0o600)

    for (const mode of [0o702, 0o770, 0o777]) {
      fs.chmodSync(folder, mode)
      const read = agents_read(agents)
      expect(Array.isArray(read) ? read.length : 0).toBe(0)
      expect(prompt_read(prompt)).toBeNull()
    }
  } finally {
    fs.chmodSync(`${root}/tldraw-sync`, 0o700)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('reading a private config sweeps a crash-orphaned key working copy', async () => {
  const { file_config_read } = await import('./agents_config')
  const { config_bytes_max } = await import('./storage')
  const root = fs.realpathSync(fs.mkdtempSync('/tmp/config-voice-temp-'))
  try {
    const file = `${root}/voice.toml`
    const orphaned = `${root}/voice.toml.0123456789abcdef.tmp`
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    fs.writeFileSync(file, 'hear = "here"\n', { mode: 0o600 })
    fs.writeFileSync(orphaned, 'hear = "openai"\nkey = "secret-key"\n', { mode: 0o600 })
    fs.utimesSync(orphaned, old, old)

    expect(file_config_read(file, config_bytes_max)).toMatchObject({ kind: 'text' })
    expect(fs.existsSync(orphaned)).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
