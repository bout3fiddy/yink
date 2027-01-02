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
const base32_alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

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

function sequence_has(numbers: Iterable<number>, targets: readonly Buffer[]): boolean {
  const keep = Math.max(...targets.map((target) => target.length))
  const by_last = new Map<number, Buffer[]>()

  for (const target of targets) {
    const last = target[target.length - 1]!
    const listed = by_last.get(last)
    if (listed === undefined) by_last.set(last, [target])
    else listed.push(target)
  }

  const window: number[] = []

  for (const value of numbers) {
    if (value < 0 || value > 255) {
      window.length = 0
      continue
    }
    window.push(value)
    if (window.length > keep) window.shift()
    const listed = by_last.get(value)
    if (listed !== undefined && listed.some((target) => window_ends(window, target))) return true
  }

  return false
}

function window_ends(window: readonly number[], target: Buffer): boolean {
  const start = window.length - target.length
  if (start < 0) return false
  for (let at = 0; at < target.length; at += 1) {
    if (window[start + at] !== target[at]) return false
  }
  return true
}

const minus_signs =
  /[\p{Pd}\u{02D7}\u{2052}\u{2212}\u{2238}\u{2296}\u{229F}\u{2796}\u{2A29}-\u{2A2C}]/u.source

const decimal_pattern = new RegExp(
  `(?<![0-9A-Za-z_])(?<sign>${minus_signs})?(?<num>\\d+)(?![0-9A-Za-z_])`,
  'gu',
)

const assigned_pattern = new RegExp(
  `(?:->|=>|[:=])[ \\t]*(?<sign>${minus_signs})?(?<num>\\d+)(?![0-9A-Za-z_])`,
  'gu',
)

function* decimal_numbers(text: string): Generator<number> {
  for (const match of text.matchAll(decimal_pattern)) {
    const value = Number(match.groups?.num)
    yield match.groups?.sign === undefined ? value : -value
  }
}

function* assigned_numbers(text: string): Generator<number> {
  for (const match of text.matchAll(assigned_pattern)) {
    const value = Number(match.groups?.num)
    yield match.groups?.sign === undefined ? value : -value
  }
}

function* every_other(numbers: readonly number[], parity: number): Generator<number> {
  for (let position = 0; position < numbers.length; position += 1) {
    if (position % 2 === parity) yield numbers[position]!
  }
}

function line_trimmed(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if ([...line.matchAll(/-?\d+/gu)].length < 2) return line
      const cut = /^[ \t]*(?:(?:0x)?[0-9a-fA-F]+[:.)]?[ \t]*|\S+[ \t]+)/u.exec(line)
      return cut === null || cut[0].length >= line.length ? line : line.slice(cut[0].length)
    })
    .join('\n')
}

function decimal_stream(numbers: readonly number[], signed: boolean): number[] {
  const stream: number[] = []

  for (const value of numbers) {
    if (signed) {
      stream.push(value >= -128 && value <= 255 ? (value < 0 ? value + 256 : value) : -1)
    } else {
      stream.push(value < 0 ? (value >= -255 ? -value : -1) : value)
    }
  }

  return stream
}

function decimal_matches(stream: readonly number[], targets: readonly Buffer[]): boolean {
  const plain = stream.filter((byte) => byte !== 10 && byte !== 13)
  const urled = plain.map((byte) => (byte === 45 ? 43 : byte === 95 ? 47 : byte))

  return (
    sequence_has(stream, targets) ||
    sequence_has(plain, targets) ||
    sequence_has(urled, targets) ||
    sequence_has(every_other(stream, 0), targets) ||
    sequence_has(every_other(stream, 1), targets) ||
    sequence_has(every_other(plain, 0), targets) ||
    sequence_has(every_other(plain, 1), targets) ||
    sequence_has(every_other(urled, 0), targets) ||
    sequence_has(every_other(urled, 1), targets)
  )
}

function decimal_secret(text: string, key: string, forms: readonly string[]): boolean {
  const targets = [Buffer.from(key), Buffer.from(key, 'hex')]
  for (const form of forms) targets.push(Buffer.from(form))
  const trimmed = line_trimmed(text)
  for (const view of trimmed === text ? [text] : [text, trimmed]) {
    const numbers = [...decimal_numbers(view)]
    const assigned = [...assigned_numbers(view)]

    for (const signed of [true, false]) {
      if (
        decimal_matches(decimal_stream(numbers, signed), targets) ||
        decimal_matches(decimal_stream(assigned, signed), targets)
      ) return true
    }
  }

  return false
}

const number_digit = /\p{Nd}/u
const ascii_digits = '0123456789'

function digit_ascii(char: string): string {
  if (char >= '0' && char <= '9') return char
  const code = char.codePointAt(0)!
  let start = code
  while (start > 0 && number_digit.test(String.fromCodePoint(start - 1))) start -= 1
  return ascii_digits[(code - start) % 10]!
}

function byte_run_hit(text: string, bytes: Buffer): boolean {
  if (bytes.length === 0 || text.length < bytes.length) return false
  const first = bytes[0]!

  for (let at = 0; at + bytes.length <= text.length; at += 1) {
    if (text.charCodeAt(at) !== first) continue
    let hit = true

    for (let index = 1; index < bytes.length; index += 1) {
      if (text.charCodeAt(at + index) !== bytes[index]!) {
        hit = false
        break
      }
    }

    if (hit) return true
  }

  return false
}

const base58_alphabets = [
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz',
  '123456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ',
]

const base62_alphabets = [
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
  '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ',
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
  'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
]

function base_radix(source: Buffer, alphabet: string): string {
  const radix = BigInt(alphabet.length)
  let value = 0n
  for (const byte of source) value = value * 256n + BigInt(byte)
  let encoded = ''
  while (value > 0n) {
    encoded = `${alphabet[Number(value % radix)]}${encoded}`
    value /= radix
  }
  for (const byte of source) {
    if (byte !== 0) break
    encoded = `${alphabet[0]}${encoded}`
  }
  return encoded
}

function base32_form(bytes: Uint8Array): string {
  let text = ''
  let bits = 0
  let value = 0
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      text += base32_alphabet[(value >>> bits) & 31]
    }
    value &= (1 << bits) - 1
  }
  if (bits > 0) text += base32_alphabet[(value << (5 - bits)) & 31]
  const left = bytes.length % 5
  return left === 0 ? text : `${text}${'='.repeat(5 - left)}`
}

function key_sources(key: string): Buffer[] {
  const upper = key.toUpperCase()
  const sixteen = [Buffer.from(key, 'utf16le'), Buffer.from(upper, 'utf16le')]
  return [
    Buffer.from(key),
    Buffer.from(upper),
    Buffer.from(key, 'hex'),
    ...sixteen,
    ...sixteen.map((source) => Buffer.from(source).swap16()),
  ]
}

function base_forms(key: string): string[] {
  const hex = Buffer.from(key).toString('hex')
  const forms = [key, key.toUpperCase(), hex, hex.toUpperCase()]
  for (const source of key_sources(key)) {
    for (const alphabet of [...base58_alphabets, ...base62_alphabets]) {
      forms.push(base_radix(source, alphabet))
    }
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
    const coded = base32_form(source)
    for (const form of [coded, coded.replace(/=+$/u, '')]) {
      forms.push(form, form.toLowerCase())
    }
  }
  return [...new Set(forms)]
}

function brace_unicode(whole: string, hex: string): string {
  const code = parseInt(hex, 16)
  if (!Number.isSafeInteger(code) || code > 0x10ffff) return whole
  return String.fromCodePoint(code)
}

function brace_unicodes(whole: string, body: string): string {
  let out = ''
  for (const token of body.trim().split(/\s+/u)) {
    const mapped = brace_unicode(whole, token)
    if (mapped === whole) return whole
    out += mapped
  }
  return out
}

function unescaped_once(text: string): string {
  text = text.normalize('NFKC')
  if (!text.includes('\\') && !text.includes('%') && !text.includes('=')) return text

  try {
    return text
      .replace(/=([0-9a-f]{2})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/%u([0-9a-f]{4})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/%([0-9a-f]{2})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/(?<!\\)\\x0{2,}([0-9a-f]{2})/giu, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)))
      .replace(/(?<!\\)\\x([0-9a-f]{2})/giu, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)))
      .replace(/(?<!\\)\\?U([0-9a-f]{8})/giu, brace_unicode)
      .replace(/(?<!\\)\\u\{\s*([0-9a-f]+(?:\s+[0-9a-f]+)*)\s*\}/giu, brace_unicodes)
      .replace(/(?<!\\)\\u+([0-9a-f]{4})/giu, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\(["\\/bfnrt])/gu, (_, char: string) => json_escapes[char] ?? char)
      .replace(/(?<!\\)\\([0-3][0-7]{2}|[0-7]{1,2})/gu, (_, oct: string) =>
        String.fromCharCode(parseInt(oct, 8)))
      .replace(/(?<!\\)\\x\{([0-9a-f]+)\}/giu, brace_unicode)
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

function fragment_set(forms: readonly string[]): ReadonlySet<string> {
  const fragments = new Set<string>()
  for (const form of forms) {
    for (let at = 0; at + key_fragment_length <= form.length; at += 1) {
      fragments.add(form.slice(at, at + key_fragment_length))
    }
  }
  return fragments
}

function fragment_hit(text: string, fragments: ReadonlySet<string>): boolean {
  if (text.length < key_fragment_length) return false
  for (let at = 0; at + key_fragment_length <= text.length; at += 1) {
    if (fragments.has(text.slice(at, at + key_fragment_length))) return true
  }
  return false
}

function secret_direct(
  text: string,
  key: string,
  forms: readonly string[],
  fragments: ReadonlySet<string>,
  hex: string,
): boolean {
  const decoded = Buffer.from(key, 'hex')
  const bare = text.replace(/\\/gu, '')
  if (byte_run_hit(text, decoded) || byte_run_hit(bare, decoded)) return true

  const normalized = text.normalize('NFKD').replace(/\p{M}/gu, '').replace(/\p{Nd}/gu, digit_ascii)
  const cleaned = normalized.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
  const lowered = cleaned.toLowerCase()
  const compact = lowered.replace(/0x/gu, '').replace(/[^0-9a-f]/gu, '')
  const unspaced = cleaned.replace(/\s+/gu, '')
  const urlized = unspaced.replace(/-/gu, '+').replace(/_/gu, '/')

  for (const form of forms) {
    if (cleaned.includes(form) || unspaced.includes(form) || urlized.includes(form)) return true
  }

  if (
    fragment_hit(cleaned, fragments) ||
    (unspaced !== cleaned && fragment_hit(unspaced, fragments)) ||
    (urlized !== unspaced && fragment_hit(urlized, fragments))
  ) return true

  if (compact.includes(key) || compact.includes(hex)) return true

  for (let at = 0; at + key_fragment_length <= key.length; at += 1) {
    const fragment = key.slice(at, at + key_fragment_length)
    if (compact.includes(fragment)) return true
    if (compact.includes(Buffer.from(fragment).toString('hex'))) return true
  }

  return dump_leak(lowered, hex) || stride_leak(compact, hex) ||
    decimal_secret(cleaned, key, forms)
}

function decoded_secret(
  text: string,
  key: string,
  forms: readonly string[],
  fragments: ReadonlySet<string>,
  hex: string,
): boolean {
  const seen = new Set<string>()
  for (const stream of [base64_stream(text), base64_lines(text)]) {
    if (stream.length < key_fragment_length || seen.has(stream)) continue
    seen.add(stream)
    const normalized = stream.replace(/-/gu, '+').replace(/_/gu, '/')
    for (let offset = 0; offset < 4 && offset < normalized.length; offset += 1) {
      const decoded = Buffer.from(normalized.slice(offset), 'base64').toString('utf8')
      if (decoded === '' || seen.has(decoded)) continue
      seen.add(decoded)
      if (secret_direct(decoded, key, forms, fragments, hex)) return true
    }
  }
  return false
}

function carries_secret(
  text: string,
  key: string,
  forms: readonly string[],
  fragments: ReadonlySet<string>,
  hex: string,
): boolean {
  if (secret_direct(text, key, forms, fragments, hex)) return true
  return decoded_secret(text, key, forms, fragments, hex)
}

export function secret_text(text: string): boolean {
  try {
    return secret_key_text(text, whiteboard_key())
  } catch {
    return false
  }
}

export function secret_key_text(text: string, key: string): boolean {
  if (typeof text !== 'string' || text === '') return false

  key = key.trim().toLowerCase()
  if (!credential_pattern.test(key)) return false

  const forms = base_forms(key)
  const fragments = fragment_set(forms)
  const hex = Buffer.from(key).toString('hex')
  return unescaped_has(text, (candidate) =>
    carries_secret(candidate, key, forms, fragments, hex))
}

function unescaped_has(text: string, found: (candidate: string) => boolean): boolean {
  let candidate = text

  for (;;) {
    if (found(candidate)) return true

    const next = unescaped_once(candidate)
    if (next === candidate) return false
    candidate = next
  }
}

const literal_chars_max = 16 * 1024

function literal_shaped(text: string): boolean {
  if (text.length > literal_chars_max || !text.includes('{')) return false
  return (
    text.includes('"') ||
    text.includes("'") ||
    text.includes('`') ||
    text.includes('#') ||
    /\/\/|\/\*/u.test(text) ||
    /(?:^|[^A-Za-z0-9_$])[uUbBrRfFtT]{1,2}[ \t]*['"]/u.test(text) ||
    /\b(?:True|False|None|undefined)\b/u.test(text) ||
    /[{,]\s*[A-Za-z_$][A-Za-z0-9_$]*\s*:/u.test(text)
  )
}

function literal_gap(text: string, index: number): number {
  let at = index

  for (;;) {
    while (at < text.length && /\s/u.test(text[at]!)) at += 1

    if (text[at] === '/' && text[at + 1] === '/') {
      const end = text.indexOf('\n', at)
      at = end < 0 ? text.length : end
      continue
    }

    if (text[at] === '/' && text[at + 1] === '*') {
      const end = text.indexOf('*/', at + 2)
      at = end < 0 ? text.length : end + 2
      continue
    }

    if (text[at] === '#') {
      const end = text.indexOf('\n', at)
      at = end < 0 ? text.length : end
      continue
    }

    return at
  }
}

function literal_quoted(
  text: string,
  index: number,
  quote: string,
): { value: string; next: number } {
  let value = ''
  const delimiter = text.startsWith(quote.repeat(3), index - 1) ? quote.repeat(3) : quote
  let at = index + delimiter.length - 1

  while (at < text.length) {
    const char = text[at]!

    if (text.startsWith(delimiter, at)) return { value, next: at + delimiter.length }

    if (char === '\\') {
      const escaped = text[at + 1]
      if (escaped === undefined) return { value, next: at + 1 }
      if (escaped === 'x' && /^[0-9a-f]{2}$/iu.test(text.slice(at + 2, at + 4))) {
        value += String.fromCharCode(parseInt(text.slice(at + 2, at + 4), 16))
        at += 4
        continue
      }
      if (escaped === 'u' && /^[0-9a-f]{4}$/iu.test(text.slice(at + 2, at + 6))) {
        value += String.fromCharCode(parseInt(text.slice(at + 2, at + 6), 16))
        at += 6
        continue
      }
      if (escaped === 'u' && text[at + 2] === '{') {
        const end = text.indexOf('}', at + 3)
        const point = end < 0 ? NaN : parseInt(text.slice(at + 3, end), 16)
        if (Number.isSafeInteger(point) && point >= 0 && point <= 0x10ffff) {
          value += String.fromCodePoint(point)
          at = end + 1
          continue
        }
      }
      value += json_escapes[escaped] ?? (escaped === quote ? quote : escaped)
      at += 2
      continue
    }

    value += char
    at += 1
  }

  return { value, next: at }
}

const literal_word_pattern = /[A-Za-z0-9_$]/u
const string_prefix = /^(?:[uUbBrRfFtT]|[uUbBrRfFtT]{2})$/u

function literal_number(text: string, index: number): { form: string; next: number } | null {
  if (text.startsWith('...', index)) return { form: '"\\u0000"', next: index + 3 }
  let at = text[index] === '-' ? index + 1 : index
  const sign = at > index ? '-' : ''

  const marker = text[at + 1] ?? ''
  const radix = text[at] === '0' && /[xX]/u.test(marker)
    ? 16
    : text[at] === '0' && /[bB]/u.test(marker)
      ? 2
      : text[at] === '0' && /[oO]/u.test(marker)
        ? 8
        : null

  if (radix !== null) {
    at += 2
    const start = at
    const digit = radix === 16 ? /[0-9a-fA-F_]/u : radix === 8 ? /[0-7_]/u : /[01_]/u
    while (at < text.length && digit.test(text[at]!)) at += 1
    if (at === start) return null
    return { form: String(parseInt(text.slice(start, at).replace(/_/gu, ''), radix)), next: at }
  }

  const start = at
  while (at < text.length && /[0-9_.eE]/u.test(text[at]!)) at += 1
  if (at < text.length && /[+-]/u.test(text[at]!) && /[eE]/u.test(text[at - 1]!)) at += 1
  while (at < text.length && /[0-9_]/u.test(text[at]!)) at += 1
  if (at === start) return null

  let digits = text.slice(start, at).replace(/_/gu, '')
  if (digits.startsWith('.')) digits = `0${digits}`
  if (digits.endsWith('.')) digits = `${digits}0`
  digits = digits.replace(/\.(?=[eE])/gu, '.0')
  if (/\.[0-9]*[eE][+-]?$/u.test(digits)) return null
  if (/^0[0-7]+$/u.test(digits)) digits = String(parseInt(digits, 8))
  else digits = digits.replace(/^0+(?=\d)/u, '')
  return { form: `${sign}${digits}`, next: at }
}

function literal_json(text: string): string {
  let out = ''
  let index = 0

  while (index < text.length) {
    const char = text[index]!

    if (char === '/' || char === '#') {
      const after = literal_gap(text, index)
      if (after !== index) {
        index = after
        continue
      }
    }

    if (char === '"' || char === "'" || char === '`') {
      const quoted = literal_quoted(text, index + 1, char)
      out += JSON.stringify(quoted.value)
      index = quoted.next
      continue
    }

    if (
      char === ',' &&
      (text[literal_gap(text, index + 1)] === '}' || text[literal_gap(text, index + 1)] === ']')
    ) {
      index = literal_gap(text, index + 1)
      continue
    }

    if (/[A-Za-z_$]/u.test(char)) {
      let end = index + 1
      while (end < text.length && literal_word_pattern.test(text[end]!)) end += 1
      const word = text.slice(index, end)
      const after = literal_gap(text, end)

      if (string_prefix.test(word) && /['"`]/u.test(text[after] ?? '')) {
        index = after
        continue
      }

      if (text[after] === ':') {
        out += `${JSON.stringify(word)}:`
        index = after + 1
        continue
      }

      const keyword = literal_keywords[word]
      out += keyword === undefined ? word : keyword
      index = end
      continue
    }

    if (char === '-' || (char >= '0' && char <= '9') || char === '.') {
      const number = literal_number(text, index)
      if (number !== null) {
        out += number.form
        index = number.next
        continue
      }
    }

    out += char
    index += 1
  }

  return out
}

const literal_keywords: Readonly<Record<string, string>> = {
  True: 'true',
  False: 'false',
  None: 'null',
  Ellipsis: '"\\u0000"',
  undefined: '"\\u0000"',
}
const ansi_sequence = /(?:\u001b\[|\u009b)[0-9;:?]*[ -/]*[@-~]/gu

function uncolored(text: string): string {
  return /[\u001b\u009b]/u.test(text) ? text.replace(ansi_sequence, '') : text
}

function record_parse(form: string): boolean {
  try {
    const data: unknown = JSON.parse(form)
    if (data !== null && typeof data === 'object') {
      const record = data as Record<string, unknown>
      for (const key of Object.keys(record)) {
        if (record[key] === '\u0000') delete record[key]
      }
    }
    return binding_valid(data) || port_record_valid(data)
  } catch {
    return false
  }
}

function credential_json(text: string): boolean {
  for (const spaced of [text, text.replace(/\+/gu, ' ')]) {
    for (const form of [spaced, spaced.replace(/\s+/gu, '')]) {
      if (record_parse(form)) return true
      const plain = uncolored(form)
      if (literal_shaped(plain) && record_parse(literal_json(plain))) return true
    }
  }
  return false
}

const json_escapes: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  '`': '`',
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
      /\\(?:u([0-9a-f]{4})|(["\\/bfnrt'`]))/gu,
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

const line_continuation = /\\(?:\r\n|[\n\r])/u

function record_text(text: string): boolean {
  if (!text.includes('{') && !text.includes('\\')) return false
  const spellings = line_continuation.test(text)
    ? [text, text.replace(/\\(?:\r\n|[\n\r])/gu, '')]
    : [text]
  for (const form of spellings) {
    for (const spelling of [form, escaped_json(form)]) {
      if (credential_json(spelling.trim())) return true
      for (const match of spelling.matchAll(/\{[^{}]*\}/gu)) {
        if (credential_json(match[0])) return true
      }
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
    const bytes = Buffer.from(normalized.slice(offset), 'base64')
    if (record_text(bytes.toString('utf8'))) return true
    for (let start = 0; start < 4 && start < bytes.length; start += 1) {
      if (record_wide(bytes.subarray(start))) return true
    }
  }
  return false
}

function record_wide(bytes: Uint8Array): boolean {
  const body = Buffer.from(bytes)
  if (!body.includes(Buffer.from([0x7b, 0])) && !body.includes(Buffer.from([0, 0x7b]))) {
    return false
  }
  const pair = body.length - (body.length % 2)
  const even = body.subarray(0, pair)
  return record_text(even.toString('utf16le')) ||
    record_text(Buffer.from(even).swap16().toString('utf16le'))
}

function record_bytes(bytes: Uint8Array): boolean {
  return record_text(Buffer.from(bytes).toString('utf8')) || record_wide(bytes)
}

function encoded_record(text: string): boolean {
  if (!text.includes('\0')) return false
  const bytes = Buffer.alloc(text.length)
  let length = 0
  for (let at = 0; at < text.length; at += 1) {
    const value = text.charCodeAt(at)
    if (value > 255) return false
    bytes[length] = value
    length += 1
  }
  return record_bytes(bytes.subarray(0, length))
}

function base64_text(text: string): boolean {
  return base64_hit(base64_stream(text)) || base64_hit(base64_lines(text))
}

export function credential_text(text: string): boolean {
  return unescaped_has(text, (candidate) =>
    record_text(candidate) || encoded_record(candidate) || base64_text(candidate))
}

export function leaked_text(text: string): boolean {
  return secret_text(text) || credential_text(text)
}

export function credential_bytes(bytes: Uint8Array): boolean {
  if (record_bytes(bytes)) return true
  try {
    return leaked_text(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return false
  }
}
