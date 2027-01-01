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
const base64_alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function pad_variants(form: string, data_chars: number, pads: number, url_safe: boolean): string[] {
  if (pads === 0 || data_chars === 0) return []
  const unused = pads === 2 ? 4 : 2
  const index = data_chars - 1
  const value = base64_alphabet.indexOf(form[index]!)
  if (value < 0) return []
  const start = value & ~((1 << unused) - 1)
  const variants: string[] = []
  for (let low = 0; low < 1 << unused; low += 1) {
    const sextet = start + low
    const char = sextet === 62 ? (url_safe ? '-' : '+') : sextet === 63 ? (url_safe ? '_' : '/')
      : base64_alphabet[sextet]!
    variants.push(`${form.slice(0, index)}${char}${form.slice(index + 1)}`)
  }
  return variants
}

function base_forms(key: string): string[] {
  const hex = Buffer.from(key).toString('hex')
  const forms = [key, key.toUpperCase(), hex, hex.toUpperCase()]
  for (const source of [
    Buffer.from(key),
    Buffer.from(key.toUpperCase()),
    Buffer.from(key, 'hex'),
  ]) {
    const plain = source.toString('base64')
    const unpadded = plain.replace(/=+$/u, '')
    const url = plain.replace(/\+/gu, '-').replace(/\//gu, '_')
    const url_unpadded = url.replace(/=+$/u, '')
    const pads = plain.length - unpadded.length
    const data_chars = unpadded.length
    for (const form of [plain, unpadded]) {
      forms.push(form, ...pad_variants(form, data_chars, pads, false))
    }
    for (const form of [url, url_unpadded]) {
      forms.push(form, ...pad_variants(form, data_chars, pads, true))
    }
  }
  return [...new Set(forms)]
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

const dump_address = /^[0-9a-f]{1,8}\s*:?[\t ]+/iu
const dump_window = 16

function dump_leak(text: string, hex: string): boolean {
  let stream = ''

  for (const raw of text.split('\n')) {
    const line = raw.replace(/^[ \t]+/u, '')
    const rest = dump_address.exec(line)
    if (rest === null) continue
    const data = line.slice(rest[0].length).replace(/\s{2,}.*$/u, '')
    stream += data.replace(/[^0-9a-f]/giu, '')
  }

  for (let at = 0; at + dump_window <= stream.length; at += 1) {
    if (hex.includes(stream.slice(at, at + dump_window))) return true
  }

  return false
}

function stride_leak(compact: string, hex: string): boolean {
  const first = hex.slice(0, 2)

  for (let gap = 1; gap <= 16; gap += 1) {
    const step = gap + 2
    let at = compact.indexOf(first)
    while (at >= 0) {
      let found = true
      for (let index = 1; index * 2 < hex.length; index += 1) {
        const start = at + index * step
        if (compact.slice(start, start + 2) !== hex.slice(index * 2, index * 2 + 2)) {
          found = false
          break
        }
      }
      if (found) return true
      at = compact.indexOf(first, at + 1)
    }
  }

  return false
}

function carries_secret(text: string, key: string): boolean {
  const normalized = text.normalize('NFKC')
  const cleaned = normalized.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
  const lowered = cleaned.toLowerCase()
  const compact = lowered.replace(/0x/gu, '').replace(/[^0-9a-f]/gu, '')
  const unspaced = cleaned.replace(/\s+/gu, '')
  const urlized = unspaced.replace(/-/gu, '+').replace(/_/gu, '/')
  const hex = Buffer.from(key).toString('hex')

  for (const form of base_forms(key)) {
    if (cleaned.includes(form) || unspaced.includes(form) || urlized.includes(form)) return true
  }

  if (compact.includes(key) || compact.includes(hex)) return true

  for (let at = 0; at + key_fragment_length <= key.length; at += 1) {
    const fragment = key.slice(at, at + key_fragment_length)
    if (compact.includes(fragment)) return true
    if (compact.includes(Buffer.from(fragment).toString('hex'))) return true
  }

  return dump_leak(lowered, hex) || stride_leak(compact, hex)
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
  if (!text.includes('\\')) return text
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
  if (!text.includes('{') && !text.includes('\\')) return false
  for (const form of [text, escaped_json(text)]) {
    if (credential_json(form.trim())) return true
    for (const match of form.matchAll(/\{[^{}]*\}/gu)) {
      if (credential_json(match[0])) return true
    }
  }
  return false
}

function line_body(raw: string): string {
  let rest = raw.replace(/^[ \t]+/u, '')
  for (;;) {
    const next = rest.replace(/^(?:>[ \t]*|[+*-][ \t]+|[0-9]{1,9}[.)][ \t]+)/u, '')
    if (next === rest) return rest
    rest = next
  }
}

function base64_stream(text: string): string {
  let stream = ''
  for (const raw of text.split('\n')) stream += line_body(raw)
  return stream.replace(/[^A-Za-z0-9+/_-]/gu, '')
}

function pure_line(raw: string): string | null {
  const body = line_body(raw).trim()
  if (body === '' || /[ \t]/u.test(body)) return null
  return /^[A-Za-z0-9+/_-]{8,}={0,2}$/u.test(body) ? body : null
}

function base64_lines(text: string): string {
  let stream = ''
  for (const raw of text.split('\n')) {
    const compact = pure_line(raw)
    if (compact !== null) stream += compact
  }
  return stream.replace(/[^A-Za-z0-9+/_-]/gu, '')
}

function base64_hit(stream: string): boolean {
  if (stream.length < key_fragment_length) return false
  const normalized = stream.replace(/-/gu, '+').replace(/_/gu, '/')
  for (let offset = 0; offset < 4 && offset < normalized.length; offset += 1) {
    const decoded = Buffer.from(normalized.slice(offset), 'base64').toString('utf8')
    if (record_text(decoded)) return true
  }
  return false
}

function base64_text(text: string): boolean {
  return base64_hit(base64_stream(text)) || base64_hit(base64_lines(text))
}

export function credential_text(text: string): boolean {
  let candidate = text

  for (let round = 0; round < 2; round += 1) {
    if (record_text(candidate) || base64_text(candidate)) return true
    const next = unescaped_once(candidate)
    if (next === candidate) return false
    candidate = next
  }

  return record_text(candidate) || base64_text(candidate)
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
