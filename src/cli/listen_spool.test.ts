import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spool_open, spool_put, spool_take } from './listen_spool'

test('after another waiter takes a released line, only it can settle that claim', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-'))
  const close = spool_open(directory)!
  try {
    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10 })
    spool_put(directory, line)
    const first = spool_take(directory)!
    first.release()
    const next = spool_take(directory)!
    expect(next.line).toBe(line)

    first.release()
    expect(spool_take(directory)).toBeNull()
    first.done()
    next.release()
    const last = spool_take(directory)!
    expect(last.line).toBe(line)
    last.done()
    last.release()
    spool_put(directory, line)
    expect(spool_take(directory)).toBeNull()
  } finally {
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
