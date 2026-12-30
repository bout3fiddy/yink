import { expect, test } from 'bun:test'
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
