import path from 'node:path'
import { generation_headers } from '../shared/generation'
import { credential_pattern, type Binding } from '../shared/whiteboard'
import { data_directory } from './board_process'
import { private_text } from './whiteboard_file'

export function binding_headers(binding: Binding) {
  return {
    'x-board-crops': '1',
    'x-board-pictures': '1',
    authorization: `Bearer ${binding.token}`, 'x-board-owner': binding.owner,
    ...generation_headers(binding.generation),
  }
}

export function machine_headers() {
  const key = private_text(path.join(data_directory(), 'whiteboard.key'))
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

function unescaped_once(text: string): string {
  try {
    return text
      .replace(/%([0-9a-f]{2})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\x([0-9a-f]{2})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\u\{([0-9a-f]{1,5})\}/giu, (_, hex: string) =>
        String.fromCodePoint(parseInt(hex, 16)))
      .replace(/\\u([0-9a-f]{4})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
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
    key = private_text(path.join(data_directory(), 'whiteboard.key')).trim().toLowerCase()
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
