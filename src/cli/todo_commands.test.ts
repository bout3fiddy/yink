import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from '../server/board_registry'
import { server_start, static_files_load } from '../server/http'
import { pairing_create } from '../server/pairing'
import type { Options } from './commands'
import { todo_add, todo_list } from './todo_commands'

const machine_key = 'a'.repeat(64)
let cleanup: (() => Promise<void>) | null = null

async function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-cli-')))
  const statics = path.join(root, 'static')
  const data_dir = path.join(root, 'data')
  fs.mkdirSync(statics)
  fs.mkdirSync(data_dir)
  fs.writeFileSync(
    path.join(statics, 'index.html'),
    '<!doctype html><html><title>Board</title></html>',
  )
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1', machine_key,
    static_files: static_files_load(statics), pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  fs.writeFileSync(
    path.join(data_dir, 'server.json'),
    JSON.stringify({ pid: process.pid, port: server.port }),
  )
  fs.writeFileSync(path.join(data_dir, 'whiteboard.key'), machine_key, { mode: 0o600 })
  const prior = process.env.BOARD_DATA_DIR
  process.env.BOARD_DATA_DIR = data_dir
  cleanup = async () => {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

const opts = (fields: Partial<Options>): Options => fields as Options

test('an empty binding path in todo-add is refused, not treated as the person', async () => {
  await setup()
  const event = 'aaaaaaaa-0000-0000-0000-000000000001'
  for (const fields of [
    { binding: '', title: 'Agent task', note: 'Do the steps.', 'requested-by': event },
    { binding: '', title: 'Agent task without steps' },
  ]) {
    const outcome = await todo_add(opts(fields))
    expect(outcome.kind).toBe('failure')
  }
  const listed = await todo_list(opts({}))
  expect(listed.kind === 'success' ? (listed.data.items as unknown[]).length : -1).toBe(0)
})

test('a gone or malformed binding file fails as one invalid_binding outcome', async () => {
  const { todo_suggest } = await import('./todo_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-binding-')))
  try {
    const gone = path.join(root, 'gone.binding')
    const malformed = path.join(root, 'malformed.binding')
    fs.writeFileSync(malformed, 'not json', { mode: 0o600 })
    for (const binding of [gone, malformed]) {
      const outcome = await todo_suggest(
        opts({ binding, title: 'Agent task', note: 'Open the page and check it.' }),
      )
      expect(outcome.kind).toBe('failure')
      if (outcome.kind === 'failure') {
        expect(outcome.code).toBe('invalid_binding')
        expect(outcome.message.endsWith('.')).toBe(true)
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
