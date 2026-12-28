import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { board_find } from './board_client'
import { server_state_claim, server_state_release } from '../server/server_state'
import { known_of } from '../simulation/known'

test('the simulation looks for the crash startup refusal again', async () => {
  expect(known_of('the board does not start: Next: run yink stop', '')).toBeUndefined()
  expect(known_of('the board does not come back: Next: run yink stop', '')).toBeUndefined()

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-client-'))
  const other = Bun.spawn([
    process.execPath, '-e', 'setInterval(() => {}, 60_000)', 'yink', 'serve',
  ])
  try {
    await Bun.sleep(50)
    fs.writeFileSync(
      path.join(directory, 'server.json'),
      `${JSON.stringify({ pid: other.pid, port: 1 })}\n`,
    )
    expect(await board_find(directory)).toEqual({ kind: 'not_running' })
    expect(server_state_claim(directory, { pid: process.pid, port: 1 }))
      .toEqual({ kind: 'claimed' })
    server_state_release(directory)
  } finally {
    other.kill()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
