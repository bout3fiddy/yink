import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listen_hosted } from './whiteboard_listen'

test('a hosted listener with a missing transcriber keeps listening', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'listener-gone-')))
  const saved = process.env.BOARD_DATA_DIR
  process.env.BOARD_DATA_DIR = path.join(dir, 'no-board')
  const binding = path.join(dir, 'agent.binding')

  try {
    fs.writeFileSync(
      binding,
      JSON.stringify({ session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }),
      { mode: 0o600 },
    )
    const logs: string[] = []
    const missing = path.join(dir, 'removed-release', 'tools', 'hear.py')
    const listener = listen_hosted(binding, missing, false, () => {}, undefined, (line) => {
      logs.push(line)
    })
    expect(await listener.ended).toBe('board_gone')
    expect(logs.some((line) => line.includes(missing) && line.includes('unavailable'))).toBe(true)
  } finally {
    if (saved === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = saved
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 10_000)
