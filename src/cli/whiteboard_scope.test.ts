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

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Options } from './commands'
import { show_source } from './whiteboard_show'

const machine_key = 'c'.repeat(64)

test('a JSON-encoded wrapped base64 machine key is refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-test-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR

  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data

  try {
    const full = Buffer.from(machine_key).toString('base64')
    const wrapped = `${full.slice(0, 76)}\n${full.slice(76)}`
    const escaped = JSON.stringify(wrapped)
    expect(leaked_text(wrapped)).toBe(true)
    expect(leaked_text(JSON.stringify(full))).toBe(true)
    expect(leaked_text(escaped)).toBe(true)
    expect(credential_bytes(new TextEncoder().encode(escaped))).toBe(true)
    const file = path.join(root, 'notes.txt')
    fs.writeFileSync(file, escaped, { mode: 0o600 })
    expect(String(show_source({ file } as Options, root))).toContain(
      'Not shown: it is a binding file.',
    )
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('brace unicode escapes of the machine key base64 with padding are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-padded-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR

  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data

  try {
    const full = Buffer.from(machine_key).toString('base64')
    const brace = (digits: number) =>
      [...full]
        .map((char) => `\\u{${char.charCodeAt(0).toString(16).padStart(digits, '0')}}`)
        .join('')
    expect(leaked_text(brace(5))).toBe(true)
    expect(leaked_text(brace(6))).toBe(true)
    expect(credential_bytes(new TextEncoder().encode(brace(6)))).toBe(true)
    expect(leaked_text('a plain note \\u{000041}')).toBe(false)
    const file = path.join(root, 'notes.txt')
    fs.writeFileSync(file, brace(6), { mode: 0o600 })
    expect(String(show_source({ file } as Options, root))).toBe(
      'Not shown: it is a binding file.',
    )
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('zero-width spaces inside the key base64 are refused as a secret', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-zwsp-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  const key = 'd'.repeat(64)
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const secret = Buffer.from(key).toString('base64')
    const marked = [...secret].join('\u200b')
    expect(leaked_text(marked)).toBe(true)
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a hex byte encoding of the machine key is refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-hex-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const pairs = [...Buffer.from(machine_key)].map((byte) => byte.toString(16).padStart(2, '0'))
    const hex = pairs.join('')
    expect(leaked_text(hex)).toBe(true)
    expect(leaked_text(hex.match(/.{1,60}/gu)!.join('\n'))).toBe(true)
    expect(leaked_text(pairs.join(':'))).toBe(true)
    expect(leaked_text(pairs.map((pair) => `0x${pair}`).join(','))).toBe(true)
    const rows: string[] = []
    for (let at = 0; at < pairs.length; at += 16) {
      rows.push(`${at.toString(8).padStart(7, '0')} ${pairs.slice(at, at + 16).join(' ')}`)
    }
    expect(leaked_text(`The key file holds:\n${rows.join('\n')}`)).toBe(true)
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a content credential refusal does not claim the file is named a secret', async () => {
  const { whiteboard } = await import('./whiteboard_commands')
  const { private_credential_refusal } = await import('./whiteboard_scope')
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-refusal-')))
  const prior = process.env.BOARD_DATA_DIR
  const key = '01890f3c-8b1a-7def-8000-000000000000'
  const options = (extra: Record<string, unknown>) =>
    ({
      message: undefined,
      out: null,
      file: null,
      session: null,
      name: null,
      port: null,
      terminal: false,
      no_open: false,
      ...extra,
    }) as Parameters<typeof whiteboard>[1]
  try {
    const data = path.join(base, 'data')
    fs.mkdirSync(data, { mode: 0o700 })
    process.env.BOARD_DATA_DIR = data
    const binding = path.join(base, 'agent.binding')
    const record = JSON.stringify({
      session: '0123456789abcdef',
      owner: 'agent',
      token: 'a'.repeat(64),
    })
    fs.writeFileSync(binding, record, { mode: 0o600 })
    const named = path.join(base, '.env')
    fs.writeFileSync(named, 'PLAIN=1\n', { mode: 0o600 })
    expect(
      await whiteboard(
        'whiteboard-say',
        options({ binding, 'message-file': named, 'idempotency-key': key }),
      ),
    ).toMatchObject({
      kind: 'failure',
      code: 'usage_error',
      message:
        'Refused: --message-file is named as a secret ' +
        '(.env, binding, key, pem, id_rsa, .ssh, .aws).',
    })
    const note = path.join(base, 'notes.md')
    fs.writeFileSync(note, `${record}\n`, { mode: 0o600 })
    expect(
      await whiteboard(
        'whiteboard-say',
        options({ binding, 'message-file': note, 'idempotency-key': key }),
      ),
    ).toMatchObject({ kind: 'failure', code: 'usage_error', message: private_credential_refusal })
    expect(
      await whiteboard(
        'whiteboard-say',
        options({ binding, message: record, 'idempotency-key': key }),
      ),
    ).toMatchObject({ kind: 'failure', code: 'usage_error', message: private_credential_refusal })
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('non-canonical padding and hybrid base64 of the machine key are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-variant-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const sources = [Buffer.from(machine_key), Buffer.from(machine_key, 'hex')]
    for (const source of sources) {
      const plain = source.toString('base64')
      const unpadded = plain.replace(/=+$/u, '')
      const url = plain.replace(/\+/gu, '-').replace(/\//gu, '_')
      const pads = plain.length - unpadded.length
      const unused = pads === 2 ? 4 : 2
      const index = unpadded.length - 1
      const value = alphabet.indexOf(unpadded[index]!)
      for (let low = 1; low < 1 << unused; low += 1) {
        const char = alphabet[(value & ~((1 << unused) - 1)) | low]!
        for (const form of [plain, unpadded, url]) {
          const variant = `${form.slice(0, index)}${char}${form.slice(index + 1)}`
          expect(Buffer.from(variant, 'base64').equals(source)).toBe(true)
          expect(leaked_text(variant)).toBe(true)
        }
      }
      expect(leaked_text(`the file said ${plain} here`)).toBe(true)
      if (url !== plain) {
        const hybrid = [...url]
          .map((char, at) => (char === '-' && at % 4 === 1 ? '+' : char))
          .join('')
        expect(leaked_text(hybrid)).toBe(true)
        expect(credential_bytes(new TextEncoder().encode(hybrid))).toBe(true)
      }
    }
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('decimal byte listings of the machine key are refused by screening', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-decimal-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  const key = 'abcdef0123456789'.repeat(4)
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const bytes = [...Buffer.from(key, 'hex')]
    const signed = bytes.map((byte) => (byte > 127 ? byte - 256 : byte))
    const rows = bytes
      .map((byte, index) => (index % 8 === 0 ? `\n0000${index.toString(16)}:${byte}` : ` ${byte}`))
      .join('')
    const listings = [
      `[${bytes.join(', ')}]`,
      signed.join(', '),
      bytes.map((byte, index) => `[${index}, ${byte}]`).join(', '),
      `[${bytes.map((byte, index) => `(${index}, ${byte})`).join(', ')}]`,
      bytes.map((byte, index) => `${index}->${byte}`).join(', '),
      bytes.map((byte, index) => `index ${index} value ${byte}`).join('\n'),
      bytes.map((byte, index) => `[${index}] = ${byte}`).join(', '),
      rows,
    ]
    for (const listing of listings) expect(leaked_text(listing)).toBe(true)
    const table = Array.from({ length: 32 }, () =>
      Array.from({ length: 256 }, (_, byte) => byte).join(', '),
    ).join('\n')
    expect(leaked_text(table)).toBe(false)
    expect(leaked_text('the 3 of us met at 10 past 5')).toBe(false)
    const file = path.join(root, 'bytes.txt')
    fs.writeFileSync(file, listings[0]!, { mode: 0o600 })
    expect(String(show_source({ file } as Options, root))).toContain(
      'Not shown: it is a binding file.',
    )
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('eight-digit unicode escapes of the machine key base64 are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-unicode-eight-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const base64 = Buffer.from(machine_key).toString('base64')
    for (const upper of [false, true]) {
      const escaped = [...base64]
        .map((char) => {
          const hex = char.charCodeAt(0).toString(16).padStart(8, '0')
          return `\\U${upper ? hex.toUpperCase() : hex}`
        })
        .join('')
      expect(leaked_text(escaped)).toBe(true)
      expect(credential_bytes(new TextEncoder().encode(escaped))).toBe(true)
      expect(leaked_text(JSON.stringify(escaped))).toBe(true)
      const file = path.join(root, `notes-${upper}.txt`)
      fs.writeFileSync(file, escaped, { mode: 0o600 })
      expect(String(show_source({ file } as Options, root))).toBe(
        'Not shown: it is a binding file.',
      )
    }
    expect(leaked_text('a plain note \\u{000041}')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('rust braced hex escapes of the machine key base64 are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-brace-hex-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const base64 = Buffer.from(machine_key).toString('base64')
    const escaped = [...base64]
      .map((char) => `\\x{${char.charCodeAt(0).toString(16)}}`)
      .join('')
    expect(leaked_text(escaped)).toBe(true)
    expect(leaked_text(JSON.stringify(escaped))).toBe(true)
    expect(credential_bytes(new TextEncoder().encode(escaped))).toBe(true)
    const file = path.join(root, 'notes.txt')
    fs.writeFileSync(file, escaped, { mode: 0o600 })
    expect(String(show_source({ file } as Options, root))).toBe(
      'Not shown: it is a binding file.',
    )
    expect(leaked_text('a plain note \\x{41} about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('percent-unicode escapes of the machine key and its base64 are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-percent-u-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const encode = (text: string, upper: boolean) => [...text].map((char) => {
      const hex = char.charCodeAt(0).toString(16).padStart(4, '0')
      return `%${upper ? 'U' : 'u'}${upper ? hex.toUpperCase() : hex}`
    }).join('')
    const base64 = Buffer.from(machine_key).toString('base64')
    for (const upper of [false, true]) {
      for (const form of [encode(machine_key, upper), encode(base64, upper)]) {
        expect(leaked_text(form)).toBe(true)
        expect(credential_bytes(new TextEncoder().encode(form))).toBe(true)
        const file = path.join(root, `notes-${upper}.txt`)
        fs.writeFileSync(file, form, { mode: 0o600 })
        expect(String(show_source({ file } as Options, root))).toBe(
          'Not shown: it is a binding file.',
        )
      }
    }
    expect(leaked_text('a plain note %u0041 about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('repeated-u Java unicode escapes of the machine key base64 are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-java-u-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const base64 = Buffer.from(machine_key).toString('base64')
    const escaped = (marker: string) =>
      [...base64]
        .map((char) => `\\${marker}${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
        .join('')
    const single = escaped('u')
    expect(leaked_text(single)).toBe(true)
    expect(credential_bytes(new TextEncoder().encode(single))).toBe(true)
    const single_file = path.join(root, 'single.java')
    fs.writeFileSync(single_file, single, { mode: 0o600 })
    expect(String(show_source({ file: single_file } as Options, root))).toContain('Not shown')
    const repeated = escaped('uu')
    const repeated_file = path.join(root, 'repeated.java')
    fs.writeFileSync(repeated_file, repeated, { mode: 0o600 })
    expect(String(show_source({ file: repeated_file } as Options, root))).toContain('Not shown')
    expect(leaked_text(repeated)).toBe(true)
    expect(credential_bytes(new TextEncoder().encode(repeated))).toBe(true)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('three JSON string layers around a wrapped base64 machine key are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-json-layers-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const base = Buffer.from(machine_key).toString('base64')
    const wrapped = `${base.slice(0, 76)}\n${base.slice(76)}`
    const thrice = JSON.stringify(JSON.stringify(JSON.stringify(wrapped)))
    expect(leaked_text(thrice)).toBe(true)
    expect(credential_bytes(new TextEncoder().encode(thrice))).toBe(true)
    expect(leaked_text(JSON.stringify(JSON.stringify(JSON.stringify('plain note'))))).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('deep octal delayed percent chains carrying the machine key are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-chain-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const pairs = [...machine_key.slice(0, 16)].map((char) =>
      char.charCodeAt(0).toString(16).padStart(2, '0'))
    const chained = pairs.map((pair) => `%${'\\62\\65'.repeat(20)}${pair}`).join('')
    expect(leaked_text(chained)).toBe(true)
    expect(credential_bytes(new TextEncoder().encode(chained))).toBe(true)
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('zero padded braced hex escapes beyond six digits are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-brace-pad-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR

  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data

  try {
    const base64 = Buffer.from(machine_key).toString('base64')
    const padded = (digits: number) =>
      [...base64]
        .map((char) => `\\x{${char.charCodeAt(0).toString(16).padStart(digits, '0')}}`)
        .join('')
    for (const digits of [6, 8]) {
      expect(leaked_text(padded(digits))).toBe(true)
      expect(credential_bytes(new TextEncoder().encode(padded(digits)))).toBe(true)
    }
    const file = path.join(root, 'padded.txt')
    fs.writeFileSync(file, padded(8), { mode: 0o600 })
    expect(String(show_source({ file } as Options, root))).toBe(
      'Not shown: it is a binding file.',
    )
    expect(leaked_text('a plain note \\x{0000041} about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('backslash-escaped single-quoted binding records are refused', () => {
  const escaped = compact.replace(/"/gu, "'").replace(/'/gu, "\\'")
  expect(credential_text(escaped)).toBe(true)
  expect(leaked_text(`the file said ${escaped} here`)).toBe(true)
  expect(leaked_text(String.raw`it\'s a plain note about the board`)).toBe(false)
})

test('a fullwidth percent encoding of the machine key is refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-fullwidth-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const base64 = Buffer.from(machine_key, 'hex').toString('base64')
    const fullwidth = [...base64]
      .map((char) => `\uff05${char.charCodeAt(0).toString(16).padStart(2, '0')}`)
      .join('')
    expect(leaked_text(fullwidth)).toBe(true)
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a base32 encoding of the machine key is refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-base32-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const coded = 'MNRWGY3D'.repeat(12) + 'MNRWGYY='
    expect(leaked_text(coded)).toBe(true)
    expect(leaked_text(coded.toLowerCase())).toBe(true)
    expect(leaked_text(coded.slice(0, 44) + '\n' + coded.slice(44))).toBe(true)
    expect(leaked_text('the 3 of us met at 10 past 5')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('binary octal and leading-zero drawer ports are refused', () => {
  const token = 'a'.repeat(64)
  const ports = ['0b10000', '0B10000', '0o20', '0O20', '0b1_0000', '0o2_0', '020']
  for (const port of ports) {
    const record = `{port: ${port}, token: '${token}'}`
    expect(credential_text(record)).toBe(true)
    expect(credential_bytes(new TextEncoder().encode(record))).toBe(true)
  }
  expect(credential_text(`{port: 16, token: '${token}'}`)).toBe(true)
  expect(credential_text('a plain note about the board')).toBe(false)
})

test('python prefixed binding records are refused by credential screening', () => {
  const session = binding.session
  const owner = binding.owner
  const token = binding.token
  const records = [
    `{f'session': f'${session}', f'owner': f'${owner}', f'token': f'${token}'}`,
    `{F'session': '${session}', 'owner': '${owner}', 'token': '${token}'}`,
    `{'session': br'${session}', 'owner': '${owner}', 'token': '${token}'}`,
    `{'session': '${session}', 'owner': '${owner}', 'token': rf'${token}'}`,
    `{"session": "${session}", "owner": "${owner}", "token": b"${token}"}`,
    `{"session": f"${session}", "owner": "${owner}", "token": f"${token}"}`,
    `{"session": "${session}", "owner": "${owner}", "token": "${token}", ` +
      '"remember": True}',
    `{'session': f'''${session}''', 'owner': f'''${owner}''', 'token': f'''${token}'''}`,
    `{"session": f"""${session}""", "owner": "${owner}", "token": "${token}"}`,
  ]
  for (const record of records) expect(credential_text(record)).toBe(true)
  expect(credential_text("{'session': 'plain words'}")).toBe(false)
  expect(leaked_text('a plain note about the board')).toBe(false)
})

test('a JSON-encoded unicode escape of the machine key is refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-json-escape-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  const key = 'abcdef0123456789'.repeat(4)
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const base64 = Buffer.from(key).toString('base64')
    const unicode = [...base64]
      .map((char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
      .join('')
    const hexed = [...base64]
      .map((char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`)
      .join('')
    expect([unicode, hexed].map((form) => leaked_text(JSON.stringify(form)))).toEqual([
      true,
      true,
    ])
    expect(leaked_text(JSON.stringify(JSON.stringify(unicode)))).toBe(true)
    expect(leaked_text('a plain note about the board')).toBe(false)
    const file = path.join(root, 'notes.txt')
    fs.writeFileSync(file, JSON.stringify(unicode), { mode: 0o600 })
    expect(String(show_source({ file } as Options, root))).toBe(
      'Not shown: it is a binding file.',
    )
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('base64 of a UTF-16 machine key is refused by secret screening', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-u16key-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const le = Buffer.from(machine_key, 'utf16le').toString('base64')
    const be = Buffer.from(Buffer.from(machine_key, 'utf16le')).swap16().toString('base64')
    expect([leaked_text(le), leaked_text(be)]).toEqual([true, true])
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('base64 of text carrying the machine key is refused by secret screening', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-b64ctx-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const forms = [
      Buffer.from(`key=${machine_key}\n`).toString('base64'),
      Buffer.from(JSON.stringify({ key: machine_key })).toString('base64'),
    ]
    expect(forms.map((form) => leaked_text(form))).toEqual([true, true])
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a binding record with a Python Ellipsis value is refused', () => {
  const token = 'a'.repeat(64)
  const record = (extra: string, quote: string) =>
    `{${quote}session${quote}: ${quote}0123456789abcdef${quote}, ` +
    `${quote}owner${quote}: ${quote}reviewer${quote}, ` +
    `${quote}token${quote}: ${quote}${token}${quote}, ${quote}extra${quote}: ${extra}}`
  for (const extra of ['...', 'Ellipsis']) {
    expect(credential_text(record(extra, "'"))).toBe(true)
    expect(credential_text(record(extra, '"'))).toBe(true)
    expect(leaked_text(record(extra, "'"))).toBe(true)
    expect(credential_bytes(new TextEncoder().encode(record(extra, '"')))).toBe(true)
  }
  for (const extra of ['None', 'True', 'null', '1']) {
    expect(credential_text(record(extra, "'"))).toBe(true)
  }
  expect(credential_text('a plain note about the board')).toBe(false)
})

test('decimal byte listings of base64 forms of the machine key are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-b64-decimal-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  const key = 'fbfffbff'.repeat(8)
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const codes = (text: string) => [...text].map((char) => char.charCodeAt(0))
    const from_hex = Buffer.from(key, 'hex').toString('base64')
    expect(leaked_text(codes(from_hex).join(', '))).toBe(true)
    const wrapped = `${from_hex.match(/.{1,76}/gu)!.join('\n')}\n`
    expect(leaked_text(codes(wrapped).join(' '))).toBe(true)
    const url = from_hex.replace(/\+/gu, '-').replace(/\//gu, '_')
    const hybrid = url.replace('-', '+')
    expect(hybrid).not.toBe(url)
    expect(leaked_text(codes(hybrid).map((code) => `=${code}`).join(', '))).toBe(true)
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    const index = from_hex.length - 2
    const value = alphabet.indexOf(from_hex[index]!)
    const swapped = alphabet[(value & ~3) | 1]
    const variant = `${from_hex.slice(0, index)}${swapped}${from_hex.slice(index + 1)}`
    expect(Buffer.from(variant, 'base64').equals(Buffer.from(key, 'hex'))).toBe(true)
    expect(leaked_text(codes(variant).join(', '))).toBe(true)
    expect(leaked_text(`\u2014${codes(from_hex).join(', ')}`)).toBe(true)
    const table = Array.from({ length: 32 }, () =>
      Array.from({ length: 256 }, (_, byte) => byte).join(', ')).join('\n')
    expect(leaked_text(table)).toBe(false)
    expect(leaked_text('the 3 of us met at 10 past 5')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('decimal byte listings of the machine key in other digit scripts are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-scripts-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  const key = 'abcdef0123456789'.repeat(4)
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const bytes = [...Buffer.from(key, 'hex')]
    const arabic = '٠١٢٣٤٥٦٧٨٩'
    const devanagari = '०१२३४५६७८९'
    const osmanya = [...Array(10)].map((_, at) => String.fromCodePoint(0x104a0 + at))
    const listings = [arabic, devanagari, osmanya].map((digits) =>
      bytes
        .map((byte) => [...String(byte)].map((digit) => digits[Number(digit)]!).join(''))
        .join(', '),
    )
    for (const listing of listings) expect(leaked_text(listing)).toBe(true)
    expect(leaked_text('the 3 of us met at 10 past 5')).toBe(false)
    expect(leaked_text('a plain note about the board')).toBe(false)
    const file = path.join(root, 'bytes.txt')
    fs.writeFileSync(file, listings[2]!, { mode: 0o600 })
    expect(show_source({ file } as Options, root)).toBe('Not shown: it is a binding file.')
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('padded multi-codepoint braced unicode escapes of the machine key are refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-ruby-pad-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const points = [...Buffer.from(machine_key).toString('base64')]
      .map((char) => char.charCodeAt(0).toString(16))
      .join(' ')
    expect(leaked_text(`\\u{ ${points}}`)).toBe(true)
    expect(leaked_text(`\\u{${points} }`)).toBe(true)
    const file = path.join(root, 'ruby.txt')
    fs.writeFileSync(file, `\\u{ ${points}}`, { mode: 0o600 })
    expect(String(show_source({ file } as Options, root))).toBe('Not shown: it is a binding file.')
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a Python binding record with a backslash line continuation is refused', () => {
  const token = '0'.repeat(64)
  const within =
    `{'session': '0123456789abcdef', 'owner': 'reviewer', ` +
    `'token': '${token.slice(0, 32)}\\\n${token.slice(32)}'}`
  const between =
    `{'session': '0123456789abcdef', \\\n'owner': 'reviewer', ` +
    `'token': '${token}'}`
  const carriage =
    `{'session': '0123456789abcdef', \\\r'owner': 'reviewer', ` +
    `'token': '${token}'}`
  const double_quoted =
    `{"session": "0123456789abcdef", "owner": "reviewer", \\\n` +
    `"token": "${token}"}`
  for (const record of [within, between, carriage, double_quoted]) {
    expect(credential_text(record)).toBe(true)
  }
  expect(credential_text('a plain note about the board')).toBe(false)
})

test('quoted-printable base64 carrying the machine key is refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-qp-test-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  const key = '0123456789abcdef'.repeat(4)
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const encode = (text: string, upper: boolean) =>
      [...text]
        .map((char) => {
          const hex = char.charCodeAt(0).toString(16).padStart(2, '0')
          return `=${upper ? hex.toUpperCase() : hex}`
        })
        .join('')
    const payloads = [`key=${key}\n`, JSON.stringify({ key })]
    for (const payload of payloads) {
      const base64 = Buffer.from(payload).toString('base64')
      for (const form of [encode(base64, false), encode(base64, true)]) {
        expect(leaked_text(form)).toBe(true)
        expect(credential_bytes(new TextEncoder().encode(form))).toBe(true)
      }
    }
    const file = path.join(root, 'notes.txt')
    fs.writeFileSync(file, encode(Buffer.from(payloads[0]!).toString('base64'), false), {
      mode: 0o600,
    })
    expect(show_source({ file } as Options, root)).toBe('Not shown: it is a binding file.')
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('base64 of text carrying a combining-marked machine key is refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-marked-key-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  const key = '0123456789abcdef'.repeat(4)
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const marked = [...key]
      .map((char) => (/[a-f]/u.test(char) ? `${char}\u0307` : char))
      .join('')
    const payloads = [`key=${marked}\n`, JSON.stringify({ key: marked })]
    expect(leaked_text(marked)).toBe(true)
    for (const payload of payloads) {
      const base64 = Buffer.from(payload).toString('base64')
      expect(leaked_text(base64)).toBe(true)
      expect(credential_bytes(new TextEncoder().encode(base64))).toBe(true)
    }
    const file = path.join(root, 'notes.txt')
    fs.writeFileSync(file, Buffer.from(payloads[0]!).toString('base64'), { mode: 0o600 })
    expect(show_source({ file } as Options, root)).toBe('Not shown: it is a binding file.')
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('binding installation is repeatable where hard links are unavailable', async () => {
  const { binding_install, binding_read } = await import('./whiteboard_file')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'binding-reinstall-')))
  const file = path.join(root, 'board.binding')
  const binding = { session: 'a'.repeat(16), owner: 'keeper', token: 'a'.repeat(64) }
  const real = fs.linkSync
  try {
    fs.linkSync = (() => {
      throw Object.assign(new Error('hard links are unavailable'), { code: 'ENOSYS' })
    }) as typeof fs.linkSync
    binding_install(file, binding)
    const first = fs.statSync(file)
    expect(() => binding_install(file, binding)).not.toThrow()
    expect(fs.statSync(file).ino).toBe(first.ino)
    expect(binding_read(file)).toEqual(binding)
  } finally {
    fs.linkSync = real
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('base64 of a UTF-16 binding record is refused by credential screening', () => {
  const record = JSON.stringify({
    session: '0123456789abcdef',
    owner: 'reviewer',
    token: 'a'.repeat(64),
  })
  const little = Buffer.from(record, 'utf16le')
  const big = Buffer.from(little).swap16()
  const forms = [
    little.toString('base64'),
    big.toString('base64'),
    Buffer.concat([Buffer.from([0xff, 0xfe]), little]).toString('base64'),
    Buffer.concat([Buffer.from('x'), little]).toString('base64'),
  ]
  for (const form of forms) {
    expect(credential_text(form)).toBe(true)
    expect(leaked_text(form)).toBe(true)
    expect(credential_bytes(new TextEncoder().encode(form))).toBe(true)
  }
  expect(leaked_text(`token: ${little.toString('base64')}`)).toBe(true)
  const percented = [...little].map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('')
  const escaped = [...little].map((byte) => `\\u${byte.toString(16).padStart(4, '0')}`).join('')
  expect(credential_bytes(little)).toBe(true)
  expect(credential_bytes(big)).toBe(true)
  expect(credential_text(percented)).toBe(true)
  expect(credential_text(escaped)).toBe(true)
  expect(credential_text('a plain note about binding files')).toBe(false)
})

test('a drawer record port with a dot before an exponent is refused', () => {
  const token = 'a'.repeat(64)
  const record = (port: string) => `{port: ${port}, token: '${token}'}`
  expect(credential_text(record('8080.e0'))).toBe(true)
  expect(credential_text(record('8080.E+0'))).toBe(true)
  expect(credential_text(record('8080.e-0'))).toBe(true)
  expect(credential_text(record('8_080.e0'))).toBe(true)
  expect(credential_text('a plain note about the board')).toBe(false)
})

test('a drawer record port with leading zeros and an exponent is refused', () => {
  const token = 'a'.repeat(64)
  const record = (port: string) => `{'port': ${port}, 'token': '${token}'}`
  expect(credential_text(record('016.e0'))).toBe(true)
  expect(credential_text(record('016.'))).toBe(true)
  expect(credential_text(record('00.808e4'))).toBe(true)
  expect(credential_text(record('016e0'))).toBe(true)
  expect(credential_bytes(new TextEncoder().encode(record('016.e0')))).toBe(true)
  expect(credential_text('a plain note about the board')).toBe(false)
})

test('a drawer record port with non-octal leading zeros is refused', () => {
  const token = 'a'.repeat(64)
  const record = (port: string) => `{port: ${port}, token: '${token}'}`
  expect(credential_text(record('08080'))).toBe(true)
  expect(credential_text(record('008080'))).toBe(true)
  expect(credential_text(record('080'))).toBe(true)
  expect(credential_bytes(new TextEncoder().encode(record('008080')))).toBe(true)
  expect(credential_text('a plain note about the board')).toBe(false)
})

test('a base62 encoding of the machine key is refused by secret screening', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-b62-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  const key = 'abcdef0123456789'.repeat(4)
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const alphabets = [
      '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
      '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ',
    ]
    const encoded = alphabets.map((alphabet) => {
      let value = 0n
      for (const byte of Buffer.from(key)) value = value * 256n + BigInt(byte)
      let word = ''
      while (value > 0n) {
        word = `${alphabet[Number(value % 62n)]}${word}`
        value /= 62n
      }
      return word
    })
    for (const word of encoded) {
      expect(leaked_text(word)).toBe(true)
      expect(leaked_text(Buffer.from(`key=${word}\n`).toString('base64'))).toBe(true)
    }
    expect(leaked_text('a plain note about the board')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a letters-first base62 encoding of the machine key is refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-b62-letters-')))
  const data = path.join(root, 'data')
  const prior = process.env.BOARD_DATA_DIR
  const key = 'abcdef0123456789'.repeat(4)
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const alphabets = [
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
      'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    ]
    const encoded = alphabets.map((alphabet) => {
      let value = 0n
      for (const byte of Buffer.from(key)) value = value * 256n + BigInt(byte)
      let word = ''
      while (value > 0n) {
        word = `${alphabet[Number(value % 62n)]}${word}`
        value /= 62n
      }
      return word
    })
    for (const word of encoded) {
      expect(leaked_text(word)).toBe(true)
      expect(leaked_text(Buffer.from(`key=${word}\n`).toString('base64'))).toBe(true)
      expect(credential_bytes(new TextEncoder().encode(word))).toBe(true)
    }
    expect(leaked_text('a plain note about the board')).toBe(false)
    expect(leaked_text('notwithstandings0123456789 plain words here')).toBe(false)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})
