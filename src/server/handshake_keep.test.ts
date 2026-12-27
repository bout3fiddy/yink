import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import type { Time, TimerHandle } from '../shared/time'
import { handshake_keep } from './handshake_keep'
import { https_name_file, type Names } from './own_name'

test('a refused https.name is logged once, not dropped in silence', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'handshake-refused-'))
  fs.writeFileSync(path.join(directory, https_name_file), '{not json\n', { mode: 0o600 })
  const lines: string[] = []
  const looks: (() => void)[] = []
  const ran = Promise.withResolvers<void>()
  const time: Time = {
    now_ms: () => 0,
    elapsed_ms: () => 0,
    order_next: () => 1,
    timeout_set: (callback) => {
      looks.push(callback)
      ran.resolve()
      return 0 as unknown as TimerHandle
    },
    timeout_clear: () => {},
  }
  const names: Names = {
    claim: async () => {
      throw new Error('not asked')
    },
    handshake: async () => {
      throw new Error('not asked')
    },
  }
  const keep = handshake_keep({
    directory,
    names,
    time,
    app: Promise.resolve({ id: 'a'.repeat(64), generation: null }),
    listen: async () => {
      throw new Error('no listener for a refused identity')
    },
    log: (line) => lines.push(line),
  })
  await ran.promise
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(keep.origin()).toBeNull()
  expect(lines).toEqual(['handshake: https.name holds damaged JSON'])
  looks[0]?.()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(lines).toEqual(['handshake: https.name holds damaged JSON'])
})
