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

test('an interrupted drawing response is unreachable instead of throwing', async () => {
  const { createServer } = await import('node:net')
  const { header_document_hash } = await import('../shared/constants')
  const { image_fetch } = await import('./board_client')
  const handled = Promise.withResolvers<void>()
  const sockets = new Set<import('node:net').Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.once('data', () => {
      socket.write(
        'HTTP/1.1 200 OK\r\n' +
          'Content-Type: image/png\r\n' +
          'Content-Length: 1000\r\n' +
          `${header_document_hash}: ${'a'.repeat(64)}\r\n` +
          'Connection: close\r\n\r\n',
      )
      socket.write(Buffer.from([137, 80, 78, 71]), () => socket.end())
      handled.resolve()
    })
  })
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw Error('no port')
    const outcome = image_fetch(address.port, '0123456789abcdef').then(
      (found) => found.kind,
      (error: unknown) => `rejected:${(error as Error).name}`,
    )
    await handled.promise
    expect(await outcome).toBe('unreachable')
  } finally {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('base58 encodings of the machine key bytes are refused', async () => {
  const { leaked_text } = await import('./whiteboard_scope')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-base58-')))
  const prior = process.env.BOARD_DATA_DIR
  const data = path.join(root, 'data')
  const key = 'abcdef0123456789'.repeat(4)
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    let value = 0n
    for (const byte of Buffer.from(key, 'hex')) value = value * 256n + BigInt(byte)
    let encoded = ''
    while (value > 0n) {
      encoded = `${alphabet[Number(value % 58n)]}${encoded}`
      value /= 58n
    }
    expect(leaked_text(encoded)).toBe(true)
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})
