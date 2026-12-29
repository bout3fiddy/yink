import { expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { Clock } from '../simulation/outside/clock'
import { Files } from '../simulation/outside/files'
import { FilesApi, type Caller } from '../simulation/outside/files_api'
import { sleep_file, sleep_read, sleep_write, sleepers, type SleepRecord } from './agent_sleep'

test('an agent asleep is still on the board after a power cut', () => {
  const now_ms = 1_000_000
  const uid = process.getuid?.() ?? 501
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
  const real = fs as unknown as Record<string, unknown>
  const calls = ['readFileSync', 'statSync', 'writeFileSync', 'rmSync', 'openSync', 'closeSync',
    'fsyncSync', 'renameSync', 'mkdirSync', 'fstatSync', 'readSync', 'existsSync', 'lstatSync',
    'unlinkSync', 'readdirSync']
  const held = new Map<string, unknown>()
  for (const name of calls) {
    if (typeof real[name] === 'function') held.set(name, real[name])
    if (typeof sim[name] === 'function') real[name] = sim[name]
  }
  const directory = '/home/person/agents'
  const session = 'a'.repeat(16)
  const binding = `${directory}/${session}-${crypto.randomUUID()}.binding`
  const asleep: SleepRecord = {
    session,
    member: `m-${session}-1`,
    agent: 'Claude',
    model: 'fable',
    effort: 'high',
    resume: crypto.randomUUID(),
    last_active_ms: 1,
  }
  try {
    files.make_folder(directory, 0o700, uid)
    files.make_file(binding, '{}', 0o600, uid)
    sleep_write(binding, asleep)
    expect(sleep_read(sleep_file(binding))).toEqual(asleep)
    files.power_cut((bound) => (bound > 2 ? bound - 1 : 0))
    expect(sleepers(directory, session).size).toBe(1)
  } finally {
    for (const [name, call] of held) real[name] = call
  }
})
