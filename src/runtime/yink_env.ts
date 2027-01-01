import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { file_forced, folder_forced, temps_swept, temporary_remove } from '../cli/context_files'
import { private_folder_ensure } from './feed_fs'

export const settings_file_name = 'settings.json'

const settings_bytes_max = 64 * 1024
const settings_entries_max = 256
const setting_key_pattern =
  /^(BOARD_DATA_DIR|YINK_[A-Z0-9_]+|TLDRAW_SYNC_[A-Z0-9_]+|TLDRAW_LICENSE[A-Z0-9_]*)$/
const setting_excluded = new Set([
  'YINK_HOME',
  'TLDRAW_SYNC_HOME',
  'YINK_SETTINGS',
  'YINK_BOARD',
  'TLDRAW_SYNC_BOARD',
])

export function setting_key_valid(key: string): boolean {
  return setting_key_pattern.test(key) && !setting_excluded.has(key)
}

export function install_home(package_root: string): string {
  const resolved = path.resolve(package_root)
  if (path.basename(resolved) === 'current') return path.dirname(resolved)
  const parent = path.dirname(resolved)
  if (path.basename(parent) === 'releases') return path.dirname(parent)
  try {
    const real = fs.realpathSync(resolved)
    const real_parent = path.dirname(real)
    if (path.basename(real_parent) === 'releases') return path.dirname(real_parent)
  } catch {
  }
  return resolved
}

type SettingsState =
  | { kind: 'missing' }
  | { kind: 'refused' }
  | { kind: 'read'; values: Record<string, string> }

function settings_state(file: string): SettingsState {
  let descriptor: number | null = null
  try {
    const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    descriptor = fs.openSync(file, flags)
    const stat = fs.fstatSync(descriptor)
    const uid = process.getuid?.()
    if (!stat.isFile() || (uid !== undefined && stat.uid !== uid) || stat.nlink !== 1) {
      return { kind: 'refused' }
    }
    if (stat.size > settings_bytes_max || (stat.mode & 0o022) !== 0) return { kind: 'refused' }
    const bytes = Buffer.alloc(stat.size)
    let count = 0
    while (count < bytes.length) {
      const read = fs.readSync(descriptor, bytes, count, bytes.length - count, count)
      if (read === 0) break
      count += read
    }
    if (count !== bytes.length) return { kind: 'refused' }
    const parsed = JSON.parse(bytes.toString('utf8')) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { kind: 'refused' }
    }
    const entries = Object.entries(parsed)
    if (entries.length > settings_entries_max) return { kind: 'refused' }
    const out: Record<string, string> = {}
    for (const [key, value] of entries) {
      if (setting_key_valid(key) && typeof value === 'string') out[key] = value
    }
    return { kind: 'read', values: out }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }
    return { kind: 'refused' }
  } finally {
    if (descriptor !== null) {
      try {
        fs.closeSync(descriptor)
      } catch {}
    }
  }
}

export function settings_read(file: string): Record<string, string> {
  temps_swept(path.dirname(file), (base) => base === path.basename(file))
  const state = settings_state(file)
  return state.kind === 'read' ? state.values : {}
}

export function settings_write(file: string, values: Readonly<Record<string, string>>): void {
  if (settings_state(file).kind === 'refused') {
    throw new Error('The settings file could not be read, so it was left unchanged.')
  }
  temps_swept(path.dirname(file), (base) => base === path.basename(file))
  const entries = Object.entries(values)
    .filter(([key, value]) => setting_key_valid(key) && typeof value === 'string')
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, settings_entries_max)
  const body = JSON.stringify(Object.fromEntries(entries), null, 2) + '\n'
  const folder = path.dirname(file)
  private_folder_ensure(folder)
  const partial = `${file}.${process.pid}.partial`
  temporary_remove(partial)
  try {
    fs.writeFileSync(partial, body, { mode: 0o600, flag: 'wx' })
    fs.chmodSync(partial, 0o600)
    file_forced(partial)
    fs.renameSync(partial, file)
    folder_forced(folder)
  } finally {
    temporary_remove(partial)
  }
}

export function settings_collect(
  env: NodeJS.ProcessEnv,
  data_dir: string,
  existing_file?: string,
): Record<string, string> {
  const collected: Record<string, string> = existing_file ? settings_read(existing_file) : {}
  const live: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && value !== '' && setting_key_valid(key)) live[key] = value
  }
  for (const [key, value] of Object.entries(live)) {
    const alias = alias_of(key)
    if (alias !== null && !Object.hasOwn(live, alias)) delete collected[alias]
    collected[key] = value
  }
  for (const [key, value] of Object.entries(live)) {
    if (!key.startsWith('YINK_')) continue
    const legacy = alias_of(key)
    if (legacy !== null && Object.hasOwn(collected, legacy)) collected[legacy] = value
  }
  collected.BOARD_DATA_DIR = path.resolve(data_dir)
  return collected
}

function alias_of(key: string): string | null {
  if (key.startsWith('YINK_')) return `TLDRAW_SYNC_${key.slice('YINK_'.length)}`
  if (key.startsWith('TLDRAW_SYNC_')) return `YINK_${key.slice('TLDRAW_SYNC_'.length)}`
  return null
}

export function yink_env(env: NodeJS.ProcessEnv, package_root?: string): void {
  const file =
    env.YINK_SETTINGS ||
    (package_root === undefined
      ? undefined
      : path.join(install_home(package_root), settings_file_name))
  if (file !== undefined) {
    const explicit = new Set(
      Object.entries(env)
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key),
    )
    for (const [key, value] of Object.entries(settings_read(file))) {
      const alias = alias_of(key)
      if (explicit.has(key) || (alias !== null && explicit.has(alias))) continue
      env[key] = value
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || !/^YINK_[A-Z0-9_]+$/.test(key)) continue
    env[`TLDRAW_SYNC_${key.slice('YINK_'.length)}`] = value
  }
}

const module_file = fileURLToPath(import.meta.url)
const package_root_self = path.resolve(
  path.dirname(module_file),
  module_file.endsWith('.ts') ? '../..' : '..',
)
yink_env(process.env, package_root_self)
