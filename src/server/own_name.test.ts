import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import { names_handle, type Env } from '../names/worker'
import {
  handshake_ensure,
  handshake_file,
  https_name_file,
  identity_read,
  identity_write,
  names_client,
} from './own_name'

// The phone book's own code behind the client, with its storage in memory.
export function phone_book() {
  const kv = new Map<string, string>()
  const env: Env = {
    NAMES: {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
    },
    ZONE_NAME: 'yink.app',
  }
  const request = (async (url: string, init: RequestInit) => {
    const body = String(init.body)
    const headers = { 'content-length': String(body.length) }
    return names_handle(new Request(url, { ...init, headers, body }), env, Date.now())
  }) as unknown as typeof fetch
  return { client: names_client('https://names.test', request) }
}

test('the computer claims an identity, keeps it privately, and gets its handshake', async () => {
  const book = phone_book()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-'))
  expect(identity_read(dir)).toBeNull()
  expect(await handshake_ensure(dir, book.client)).toBeNull()

  const identity = await book.client.claim()
  identity_write(dir, identity)
  expect(identity_read(dir)).toEqual(identity)
  expect(fs.statSync(path.join(dir, https_name_file)).mode & 0o777).toBe(0o600)

  const handshake = await handshake_ensure(dir, book.client)
  expect(handshake).toMatch(/^[a-km-np-z2-9]{26}\.yink\.app$/)
  expect(fs.statSync(path.join(dir, handshake_file)).mode & 0o777).toBe(0o600)
  expect(await handshake_ensure(dir, book.client)).toBe(handshake)

  fs.chmodSync(path.join(dir, https_name_file), 0o644)
  expect(identity_read(dir)).toEqual({ refused: 'https.name is readable by others' })
})

test('existing tldraw-sync.com identity and handshake files migrate to yink.app', async () => {
  const book = phone_book()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-migrate-'))
  const label = 'k3f9q2mz7x4c'
  const door = 'b'.repeat(26)
  const secret = 'a'.repeat(64)

  fs.writeFileSync(
    path.join(dir, https_name_file),
    `${JSON.stringify({ name: `${label}.tldraw-sync.com`, secret })}\n`,
    { mode: 0o600 },
  )
  fs.writeFileSync(path.join(dir, handshake_file), `${door}.tldraw-sync.com\n`, { mode: 0o600 })

  expect(identity_read(dir)).toEqual({ name: `${label}.yink.app`, secret })
  expect(fs.readFileSync(path.join(dir, https_name_file), 'utf8')).toContain(`${label}.yink.app`)
  expect(await handshake_ensure(dir, book.client)).toBe(`${door}.yink.app`)
  expect(fs.readFileSync(path.join(dir, handshake_file), 'utf8').trim()).toBe(`${door}.yink.app`)
})

test('damaged or non-object identity JSON is refused instead of throwing', async () => {
  const book = phone_book()
  for (const content of ['{not json\n', 'null\n', '123\n']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-damaged-'))
    fs.writeFileSync(path.join(dir, https_name_file), content, { mode: 0o600 })
    expect(() => identity_read(dir)).not.toThrow()
    expect(identity_read(dir)).toEqual({ refused: `${https_name_file} holds damaged JSON` })
    expect(await handshake_ensure(dir, book.client)).toBeNull()
  }
})

test('a failed private write does not block the next attempt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-retry-'))
  const identity = { name: 'k3f9q2mz7x4c.yink.app', secret: 'a'.repeat(64) }
  const handshake = `${'b'.repeat(26)}.yink.app`
  const names = { claim: async () => identity, handshake: async () => handshake }
  const file = path.join(dir, handshake_file)
  identity_write(dir, identity)
  fs.mkdirSync(file)

  await expect(handshake_ensure(dir, names)).rejects.toThrow()
  fs.rmSync(file, { recursive: true })

  await expect(handshake_ensure(dir, names)).resolves.toBe(handshake)
  expect(fs.readFileSync(file, 'utf8')).toBe(`${handshake}\n`)
})
