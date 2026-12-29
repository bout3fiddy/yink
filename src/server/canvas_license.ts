import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { file_open_private, file_text_read } from './storage'
import { license_ours, license_valid } from '../shared/canvas_license_key'

export { license_bind, license_ours, license_valid } from '../shared/canvas_license_key'

export const license_file = 'tldraw_license_key'
const license_bytes_max = 4096

export function license_clean(value: string): string {
  const key = value.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\r?\n|\r/g, '').trim()
  assert(key.length <= value.length, 'a cleaned key is never longer')
  return key
}

function license_env(env: Record<string, string | undefined>): string {
  assert(typeof env === 'object' && env !== null, 'the environment is a map of names')

  for (const name of ['TLDRAW_LICENSE_KEY', 'TLDRAW_LICENSE']) {
    for (const [key, value] of Object.entries(env)) {
      if (key.toUpperCase() !== name || value === undefined) continue

      const found = license_clean(value)

      if (found !== '') return found
    }
  }

  return ''
}

export function license_read(directory: string, env = process.env): string {
  assert(path.isAbsolute(directory), 'the data directory is an absolute path')
  assert(license_valid(license_ours), 'our key is plainly a key')
  const key = license_env(env) || license_kept(directory)
  return license_valid(key) ? key : license_ours
}

function license_kept(directory: string): string {
  assert(license_bytes_max < 65536, 'a key fits the entry page')
  const descriptor = file_open_private(path.join(directory, license_file))
  if (descriptor === null) return ''

  try {
    const stat = fs.fstatSync(descriptor)
    const uid = process.getuid?.()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > license_bytes_max) return ''
    if (uid !== undefined && stat.uid !== uid) return ''
    return license_clean(file_text_read(descriptor, license_bytes_max))
  } finally {
    fs.closeSync(descriptor)
  }
}

export function license_end_ms(key: string): number | null {
  assert(typeof key === 'string', 'a key is text')
  const encoded = key.split('.')[0]?.split('/')[1] ?? ''

  try {
    const data: unknown = JSON.parse(atob(encoded))
    if (!Array.isArray(data)) return null
    if (typeof data[2] !== 'number' || typeof data[3] !== 'string') return null
    if ((data[2] & 2) !== 0) return null

    const day_ms = Date.parse(data[3])
    return Number.isFinite(day_ms) ? day_ms + 86_400_000 : null
  } catch {
    return null
  }
}
