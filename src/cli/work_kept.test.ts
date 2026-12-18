// The work a host kept, on disk beside its binding: the next host on that binding reads it, so an
// answer the board has not heard outlives the host that gave it (host_work.test.ts).

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { work_kept_file, work_store } from './work_kept'
import { sleep_drop, sleep_file } from '../server/agent_sleep'

const id = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

// A folder of agents' bindings of its own, gone after the test.
function agents_folder(test_body: (binding: string) => void) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-work-'))

  try {
    test_body(path.join(folder, `${'b'.repeat(16)}-${id(9)}.binding`))
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

test('work kept beside a binding is read back by the next host there, written whole', () => {
  agents_folder((binding) => {
    const file = work_kept_file(binding)
    expect(file).toBe(binding.replace(/\.binding$/u, '.work'))
    expect(work_store(file).read()).toEqual([])

    const answer = {
      kind: 'ack', id: id(1), state: 'updated', message: 'Done.',
      turn: { id: id(1), part: 'answer' },
    } as const
    const failed = { kind: 'ack', id: id(3), state: 'failed', message: 'Not run again.' } as const
    const kept = [{ id: id(2) }, { id: id(1), answer }, { id: id(3), answer: failed }]
    work_store(file).write(kept)
    expect(work_store(file).read()).toEqual(kept)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)])

    work_store(file).write([])
    expect(work_store(file).read()).toEqual([])
  })
})

test('work kept that cannot be read is none, never a reason not to start', () => {
  agents_folder((binding) => {
    const file = work_kept_file(binding)
    const damaged = [
      'not json',
      '{"id":"x"}',
      JSON.stringify([{ id: 7 }]),
      JSON.stringify([{ id: id(1), answer: { kind: 'write', line: '{}' } }]),
      JSON.stringify([{ id: id(1), answer: { kind: 'ack', id: id(2), state: 'updated' } }]),
      JSON.stringify([{ id: id(1), answer: { kind: 'ack', id: id(1), state: 'working' } }]),
    ]

    for (const text of damaged) {
      fs.writeFileSync(file, text, { mode: 0o600 })
      expect(work_store(file).read()).toEqual([])
    }
  })
})

test('retiring a sleeping agent drops the work kept beside its binding', () => {
  agents_folder(binding => {
    fs.writeFileSync(binding, '')
    const file = work_kept_file(binding)
    work_store(file).write([{ id: id(1) }])
    sleep_drop(sleep_file(binding))
    expect(fs.readdirSync(path.dirname(binding))).toEqual([])
  })
})
