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
