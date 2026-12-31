import path from 'node:path'
import { generation_headers } from '../shared/generation'
import { credential_pattern, type Binding } from '../shared/whiteboard'
import { data_directory } from './board_process'
import { binding_directory, binding_valid, private_text } from './whiteboard_file'
import { port_record_valid } from './drawer_port'

export function binding_headers(binding: Binding) {
  return {
    'x-board-crops': '1',
    'x-board-pictures': '1',
    authorization: `Bearer ${binding.token}`, 'x-board-owner': binding.owner,
    ...generation_headers(binding.generation),
  }
}

function whiteboard_key(): string {
  const file = path.join(data_directory(), 'whiteboard.key')
  binding_directory(file, false)
  return private_text(file)
}

export function machine_headers() {
  const key = whiteboard_key()
  return { authorization: `Bearer ${key}` }
}

export const private_credential_refusal =
  'Refused: the text contains a private whiteboard credential.'

const key_fragment_length = 16

function base_forms(key: string): string[] {
  const forms = [key, key.toUpperCase()]
  for (const source of [
    Buffer.from(key),
    Buffer.from(key.toUpperCase()),
    Buffer.from(key, 'hex'),
  ]) {
    const plain = source.toString('base64')
    const url = plain.replace(/\+/g, '-').replace(/\//g, '_')
    forms.push(plain, plain.replace(/=+$/, ''), url, url.replace(/=+$/, ''))
  }
  return forms
}

function brace_unicode(whole: string, hex: string): string {
  const code = parseInt(hex, 16)
  if (!Number.isSafeInteger(code) || code > 0x10ffff) return whole
  return String.fromCodePoint(code)
}

function unescaped_once(text: string): string {
  try {
    return text
      .replace(/%([0-9a-f]{2})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\x([0-9a-f]{2})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\u\{([0-9a-f]+)\}/giu, brace_unicode)
      .replace(/\\u([0-9a-f]{4})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\(["\\/bfnrt])/gu, (_, char: string) => json_escapes[char] ?? char)
      .replace(/\\([0-3][0-7]{2}|[0-7]{1,2})/gu, (_, oct: string) =>
        String.fromCharCode(parseInt(oct, 8)))
  } catch {
    return text
  }
}

function carries_secret(text: string, key: string): boolean {
  const normalized = text.normalize('NFKC')
  const lowered = normalized.toLowerCase()
  const compact = lowered.replace(/0x/gu, '').replace(/[^0-9a-f]/gu, '')
  const unspaced = normalized.replace(/\s+/gu, '')

  for (const form of base_forms(key)) {
    if (normalized.includes(form) || unspaced.includes(form)) return true
  }

  if (compact.includes(key)) return true

  for (let at = 0; at + key_fragment_length <= key.length; at += 1) {
    if (compact.includes(key.slice(at, at + key_fragment_length))) return true
  }

  return false
}

export function secret_text(text: string): boolean {
  if (typeof text !== 'string' || text === '') return false

  let key: string

  try {
    key = whiteboard_key().trim().toLowerCase()
  } catch {
    return false
  }

  if (!credential_pattern.test(key)) return false

  let candidate = text

  for (let round = 0; round < 2; round += 1) {
    if (carries_secret(candidate, key)) return true
    const next = unescaped_once(candidate)
    if (next === candidate) return false
    candidate = next
  }

  return carries_secret(candidate, key)
}

function credential_json(text: string): boolean {
  for (const spaced of [text, text.replace(/\+/gu, ' ')]) {
    for (const candidate of [spaced, spaced.replace(/\s+/gu, '')]) {
      try {
        const data: unknown = JSON.parse(candidate)
        if (binding_valid(data) || port_record_valid(data)) return true
      } catch {
        continue
      }
    }
  }
  return false
}

const json_escapes: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
}

function escaped_json(text: string): string {
  let form = text
  for (let round = 0; round < 4; round += 1) {
    const next = form.replace(
      /\\(?:u([0-9a-f]{4})|(["\\/bfnrt]))/gu,
      (_, hex: string | undefined, simple: string | undefined) =>
        hex !== undefined
          ? String.fromCharCode(parseInt(hex, 16))
          : (json_escapes[simple ?? ''] ?? ''),
    )
    if (next === form) return form
    form = next
  }
  return form
}

function record_text(text: string): boolean {
  for (const form of [text, escaped_json(text)]) {
    if (credential_json(form.trim())) return true
    for (const match of form.matchAll(/\{[^{}]*\}/gu)) {
      if (credential_json(match[0])) return true
    }
  }
  return false
}

function base64_decoded(run: string): string | null {
  const normalized = run.replace(/-/gu, '+').replace(/_/gu, '/')
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(padded, 'base64'))
  } catch {
    return null
  }
}

function base64_forms(text: string): string[] {
  const forms: string[] = []
  const compact = text.replace(/\s+/gu, '')

  if (/^[A-Za-z0-9+/_-]+={0,2}$/u.test(compact)) {
    const decoded = base64_decoded(compact)
    if (decoded !== null) forms.push(decoded)
  }

  for (const match of text.matchAll(/[A-Za-z0-9+/_-]{16,}={0,2}/gu)) {
    const decoded = base64_decoded(match[0])
    if (decoded !== null) forms.push(decoded)
  }

  return forms
}

export function credential_text(text: string): boolean {
  let candidate = text

  for (let round = 0; round < 2; round += 1) {
    if (record_text(candidate)) return true
    for (const decoded of base64_forms(candidate)) {
      if (record_text(decoded)) return true
    }
    const next = unescaped_once(candidate)
    if (next === candidate) return false
    candidate = next
  }

  return (
    record_text(candidate) || base64_forms(candidate).some((decoded) => record_text(decoded))
  )
}

export function leaked_text(text: string): boolean {
  return secret_text(text) || credential_text(text)
}

export function credential_bytes(bytes: Uint8Array): boolean {
  try {
    return leaked_text(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return false
  }
}
