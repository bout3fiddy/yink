import { expect, test } from 'bun:test'
import fs from 'node:fs'
import { Clock } from '../simulation/outside/clock'
import { Files } from '../simulation/outside/files'
import { FilesApi, type Caller } from '../simulation/outside/files_api'
import { text_write } from './context_files'

const file = '/home/person/tldraw-sync/features.json'
const words = '{"workflows": true, "sketches": false}\n'
const calls = ['readFileSync', 'statSync', 'writeFileSync', 'rmSync', 'openSync', 'closeSync',
  'fsyncSync', 'renameSync', 'mkdirSync', 'fstatSync', 'readSync', 'existsSync', 'lstatSync',
  'unlinkSync']

function written_whole(ending: (files: Files) => void): string {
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
  const real = fs as unknown as Record<string, unknown>
  files.make_file(file, '{"workflows": true}\n', 0o600, 501)
  const held = new Map<string, unknown>()

  for (const name of calls) {
    if (typeof real[name] === 'function') held.set(name, real[name])
    if (typeof sim[name] === 'function') real[name] = sim[name]
  }

  try {
    text_write(file, words)
    ending(files)
    return String((sim.readFileSync as (at: string, how: string) => string)(file, 'utf8'))
  } finally {
    for (const [name, call] of held) real[name] = call
  }
}

test('words Yink saves are still saved when the power goes at once', () => {
  expect(written_whole((files) => files.power_cut(() => 0))).toBe(words)
})

test('the saved words stand when the disk wrote them out on its own', () => {
  expect(written_whole((files) => files.shut_down())).toBe(words)
})
