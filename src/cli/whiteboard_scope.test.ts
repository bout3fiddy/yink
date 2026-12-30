import { expect, test } from 'bun:test'
import { credential_bytes, credential_text, leaked_text } from './whiteboard_scope'

const binding = { session: '0123456789abcdef', owner: 'reviewer', token: 'a'.repeat(64) }
const compact = JSON.stringify(binding)
const pretty = JSON.stringify(binding, null, 2)

test('a JSON encoded pretty binding copy is refused by credential screening', () => {
  expect(credential_text(compact)).toBe(true)
  expect(credential_text(pretty)).toBe(true)
  expect(credential_text(JSON.stringify(compact))).toBe(true)
  expect(credential_text(JSON.stringify(pretty))).toBe(true)
  expect(credential_bytes(new TextEncoder().encode(JSON.stringify(pretty)))).toBe(true)
  expect(leaked_text(`the file said ${JSON.stringify(pretty)}`)).toBe(true)
  expect(credential_text(compact.replace(/"/gu, '\\"'))).toBe(true)
  expect(credential_text(JSON.stringify(pretty).replace(/"/gu, '\\u0022'))).toBe(true)
  expect(credential_text('{"session":"0123456789abcdef"}')).toBe(false)
  expect(credential_text('a plain note about binding files')).toBe(false)
})

test('percent and base64 encoded binding records are refused as credentials', () => {
  expect(credential_text(compact)).toBe(true)
  expect(credential_text(JSON.stringify(compact))).toBe(true)
  expect(credential_text(encodeURIComponent(compact))).toBe(true)
  expect(credential_text(Buffer.from(compact).toString('base64'))).toBe(true)
  expect(credential_text(compact.replace(/"/gu, '\\x22'))).toBe(true)
  expect(credential_text(compact.replace(/"/gu, '\\u0022'))).toBe(true)
  expect(credential_text(compact.replace(/"/gu, '\\042'))).toBe(true)
  expect(credential_text('ordinary notes about the board')).toBe(false)
})

test('a linked data folder keeps the whiteboard key out of outside reads', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { machine_headers, secret_text } = await import('./whiteboard_scope')
  const key = 'a'.repeat(64)
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-linked-')))
  const prior = process.env.BOARD_DATA_DIR
  try {
    const outside = path.join(root, 'outside')
    const data = path.join(root, 'data')
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'whiteboard.key'), key, { mode: 0o600 })
    fs.symlinkSync(outside, data)
    process.env.BOARD_DATA_DIR = data
    let authorization: string | null = null
    try {
      authorization = machine_headers().authorization
    } catch {}
    expect(authorization).not.toBe(`Bearer ${key}`)
    expect(secret_text(`key ${key} here`)).toBe(false)
    const plain = path.join(root, 'plain')
    fs.mkdirSync(plain)
    fs.writeFileSync(path.join(plain, 'whiteboard.key'), key, { mode: 0o600 })
    process.env.BOARD_DATA_DIR = plain
    expect(machine_headers().authorization).toBe(`Bearer ${key}`)
    expect(secret_text(`key ${key} here`)).toBe(true)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})
