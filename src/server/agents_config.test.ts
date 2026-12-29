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
