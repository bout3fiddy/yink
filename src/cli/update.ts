import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { builtinModules } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import package_json from '../../package.json'
import {
  install_home,
  setting_key_valid,
  settings_collect,
  settings_file_name,
  settings_write,
  yink_env,
} from '../runtime/yink_env'
import { private_folder_ensure } from '../runtime/feed_fs'
import { process_alive } from '../server/server_state'
import { assert } from '../shared/assert'
import {
  file_forced,
  file_text_read,
  file_text_read_checked,
  folder_forced,
  install_script_durable,
  tools_python_local,
} from './context_files'
import { cli_entry, data_directory, repo_root } from './board_process'

const releases_latest = 'https://github.com/bout3fiddy/yink/releases/latest'
const install_line = 'https://yink.app/install'
const latest_timeout_ms = 15_000
const install_fetch_timeout_ms = 30_000
const install_close_ms = 2_000
const install_script_bytes_max = 512 * 1024
const version_pattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
const record_file = 'update.json'
const lock_file = 'update.lock'
const record_bytes_max = 4096
const lock_claim_attempts_max = 3
const lock_write_grace_ms = 1000

export const updating_ms_max = 10 * 60 * 1000

const words_chars_max = 400

const releases_url = () => process.env.TLDRAW_SYNC_RELEASES_URL ?? releases_latest
const install_url = () => process.env.TLDRAW_SYNC_INSTALL_URL ?? install_line

export const version_here: string = package_json.version
assert(version_pattern.test(version_here), 'this copy has a version of three numbers')

export function version_valid(version: string): boolean {
  return version_pattern.test(version)
}

export function version_newer(version: string, than: string): boolean {
  assert(version_valid(version) && version_valid(than), 'releases have versions of three numbers')
  const parts = version.split('.').map(Number)
  const other = than.split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    const mine = parts[index] as number
    const theirs = other[index] as number
    if (mine !== theirs) return mine > theirs
  }
  return false
}

export function version_of_address(address: string): string | null {
  const tag = /\/tag\/v?([^/?#]+)$/.exec(address)?.[1] ?? null
  return tag !== null && version_valid(tag) ? tag : null
}

export async function version_latest(url = releases_url()): Promise<string | null> {
  try {
    if (url.startsWith('file://')) {
      const said = fs.readFileSync(new URL(url), 'utf8').trim().replace(/^v/, '')
      return version_valid(said) ? said : null
    }

    const signal = AbortSignal.timeout(latest_timeout_ms)
    let at = new URL(url)
    for (let hop = 0; hop < 4; hop++) {
      const answer = await fetch(at, { method: 'HEAD', redirect: 'manual', signal })
      const sent = answer.headers.get('location')
      if (sent === null || ![301, 302, 303, 307, 308].includes(answer.status)) return null
      const next = new URL(sent, at)
      if (next.origin !== at.origin || next.username || next.password) return null
      const version = version_of_address(next.href)
      if (version !== null) return version
      if (!next.pathname.endsWith('/releases/latest')) return null
      at = next
    }
    return null
  } catch {
    return null
  }
}

export function update_refused(): string | null {
  if (process.env.TLDRAW_SYNC_INSTALL_URL !== undefined) return null

  if (fs.existsSync('/.dockerenv')) {
    return `This board runs in Docker. Update it on the computer: curl -fsSL ${install_line} | sh`
  }

  if (fs.existsSync(path.join(install_home(repo_root), '.git'))) {
    return 'This is a copy of the repository. Update it with git pull, then restart the board.'
  }

  return null
}

export type UpdateRecord = {
  readonly state: 'updating' | 'failed' | 'done'
  readonly from: string
  readonly to: string
  readonly at_ms: number
  readonly words?: string
}

const record_partial_name = new RegExp(`^${record_file}\\.(\\d+)\\.[0-9a-f]{12}\\.partial$`)

function record_partials_swept(directory: string): void {
  let names: string[]
  try {
    names = fs.readdirSync(directory)
  } catch {
    return
  }
  for (const name of names) {
    const match = record_partial_name.exec(name)
    if (match === null) continue
    const pid = Number(match[1])
    if (!Number.isSafeInteger(pid) || pid <= 0) continue
    const file = path.join(directory, name)
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (stat === undefined) continue
    if (process_alive(pid) && Math.abs(Date.now() - stat.mtimeMs) < updating_ms_max) continue
    try {
      fs.rmSync(file, { force: true })
    } catch {}
  }
}

export function update_record_read(directory = data_directory()): UpdateRecord | null {
  record_partials_swept(directory)
  try {
    const text = file_text_read(path.join(directory, record_file), record_bytes_max)
    if (text === null) return null
    const value = JSON.parse(text) as Partial<UpdateRecord>
    const states = ['updating', 'failed', 'done']
    const whole =
      states.includes(value.state as string) &&
      typeof value.from === 'string' &&
      typeof value.to === 'string' &&
      Number.isSafeInteger(value.at_ms) &&
      (value.words === undefined || typeof value.words === 'string')
    return whole ? (value as UpdateRecord) : null
  } catch {
    return null
  }
}

export function update_in_flight(
  record: UpdateRecord | null,
  now_ms = Date.now(),
): record is UpdateRecord & { readonly state: 'updating' } {
  return (
    record?.state === 'updating' &&
    now_ms >= record.at_ms &&
    now_ms - record.at_ms < updating_ms_max
  )
}

export function update_record_write(record: UpdateRecord, directory = data_directory()): void {
  assert(record.words === undefined || record.words.length <= words_chars_max, 'words are short')
  private_folder_ensure(directory)
  record_partials_swept(directory)
  const file = path.join(directory, record_file)
  const partial = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.partial`
  try {
    fs.writeFileSync(partial, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
    file_forced(partial)
    fs.renameSync(partial, file)
    try {
      folder_forced(directory)
    } catch {}
  } finally {
    fs.rmSync(partial, { force: true })
  }
}

type UpdateLock = {
  readonly pid: number
  readonly started?: string
  readonly token: string
  readonly to: string
  readonly at_ms: number
  readonly handoff_at_ms?: number
}

type LockClaim =
  | { readonly claimed: true; readonly token: string }
  | { readonly claimed: false; readonly to: string | null }

const held_locks = new Map<string, string>()

function lock_path(directory: string): string {
  return path.resolve(directory, lock_file)
}

type LockRead =
  | { readonly known: true; readonly lock: UpdateLock | null }
  | { readonly known: false }

function lock_read(file: string): LockRead {
  const read = file_text_read_checked(file, record_bytes_max)
  if (!read.read) return { known: false }
  if (read.text === null) return { known: true, lock: null }
  try {
    const value = JSON.parse(read.text) as Partial<UpdateLock>
    const valid =
      Number.isInteger(value.pid) &&
      (value.pid as number) > 0 &&
      (value.started === undefined ||
        (typeof value.started === 'string' && value.started.length > 0)) &&
      typeof value.token === 'string' &&
      value.token.length > 0 &&
      typeof value.to === 'string' &&
      version_valid(value.to) &&
      Number.isSafeInteger(value.at_ms) &&
      (value.handoff_at_ms === undefined || Number.isSafeInteger(value.handoff_at_ms))
    return { known: true, lock: valid ? (value as UpdateLock) : null }
  } catch {
    return { known: true, lock: null }
  }
}

export function process_started(pid: number, local = false): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    const ps_path = process.env.PATH ? `${process.env.PATH}:/usr/bin:/bin` : '/usr/bin:/bin'
    const timezone = local ? {} : { TZ: 'UTC' }
    const first = execFileSync('ps', ['-p', `${pid}`, '-o', 'state=,lstart='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, LC_ALL: 'C', ...timezone, PATH: ps_path },
    })
      .split('\n')[0]!
      .trim()
    const space = first.search(/\s/u)
    if (space <= 0 || first.startsWith('Z')) return null
    return first.slice(space).trim().replace(/\s+/gu, ' ') || null
  } catch {
    return null
  }
}

function process_elapsed_ms(pid: number): number | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    const ps_path = process.env.PATH ? `${process.env.PATH}:/usr/bin:/bin` : '/usr/bin:/bin'
    const text = execFileSync('ps', ['-p', `${pid}`, '-o', 'etime='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, LC_ALL: 'C', PATH: ps_path },
    }).trim()
    const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text)
    if (match === null) return null
    const days = Number(match[1] ?? 0)
    const hours = Number(match[2] ?? 0)
    const minutes = Number(match[3])
    const seconds = Number(match[4])
    return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000
  } catch {
    return null
  }
}

function lock_live(file: string, lock: UpdateLock, now_ms: number): boolean {
  if (lock.pid === process.pid) return held_locks.get(file) === lock.token
  if (lock.started !== undefined) return process_started(lock.pid) === lock.started
  if (!process_alive(lock.pid)) return false
  const age_ms = now_ms - lock.at_ms
  if (age_ms >= 0) return age_ms < updating_ms_max
  const elapsed_ms = process_elapsed_ms(lock.pid)
  return elapsed_ms === null || elapsed_ms < updating_ms_max
}

function update_lock_directory(home: string, directory: string): string {
  return fs.existsSync(path.join(home, '.git')) ? directory : home
}

function update_lock_files(directory: string): string[] {
  const home = update_lock_directory(install_home(repo_root), directory)
  const shared = lock_path(home)
  const local = lock_path(directory)
  return shared === local ? [shared] : [shared, local]
}

export function update_lock_active(
  directory = data_directory(),
  now_ms = Date.now(),
): UpdateLock | null {
  for (const file of update_lock_files(directory)) {
    const read = lock_read(file)
    if (read.known && read.lock !== null && lock_live(file, read.lock, now_ms)) {
      return read.lock
    }
  }
  return null
}

function update_lock_read(directory: string): LockRead {
  for (const file of update_lock_files(directory)) {
    const read = lock_read(file)
    if (!read.known || read.lock !== null) return read
  }
  return { known: true, lock: null }
}

export function update_lock_unreadable(directory = data_directory()): boolean {
  return update_lock_files(directory).some((file) => !lock_read(file).known)
}

export function update_record_or_lock(
  directory = data_directory(),
  now_ms = Date.now(),
): UpdateRecord | null {
  const active = update_lock_active(directory, now_ms)
  if (active !== null) {
    return { state: 'updating', from: version_here, to: active.to, at_ms: now_ms }
  }
  return update_record_read(directory)
}

function reclaim_stale(reclaim: string, now_ms: number): boolean {
  const stat = fs.statSync(reclaim, { throwIfNoEntry: false })
  if (stat === undefined) return true
  const read = file_text_read_checked(reclaim, record_bytes_max)
  if (!read.read) return false
  const text = read.text
  if (text === null) return true
  const pid = Number(text.trim())
  if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && !process_alive(pid)) {
    return true
  }
  return Math.abs(now_ms - stat.mtimeMs) >= updating_ms_max
}

function lock_reclaim(file: string, prior: UpdateLock | null, now_ms: number): boolean {
  const reclaim = `${file}.reclaim`
  try {
    fs.writeFileSync(reclaim, `${process.pid}\n`, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    if (!reclaim_stale(reclaim, now_ms)) return false
    fs.rmSync(reclaim, { force: true })
    return true
  }
  try {
    const again = lock_read(file)
    if (!again.known) return false
    if (again.lock !== null && lock_live(file, again.lock, now_ms)) return false
    if (prior !== null && again.lock !== null && again.lock.token !== prior.token) return false
    fs.rmSync(file, { force: true })
    return true
  } finally {
    fs.rmSync(reclaim, { force: true })
  }
}

function update_lock_claim(
  directory: string,
  to: string,
  handoff_at_ms?: number,
  now_ms = Date.now(),
): LockClaim {
  assert(version_valid(to), 'a claimed update names a valid version')
  private_folder_ensure(directory)
  const file = lock_path(directory)
  const token = crypto.randomBytes(8).toString('hex')
  const started = process_started(process.pid)
  const mine: UpdateLock = {
    pid: process.pid,
    ...(started !== null ? { started } : {}),
    token,
    to,
    at_ms: now_ms,
    ...(handoff_at_ms !== undefined ? { handoff_at_ms } : {}),
  }

  for (let attempt = 0; attempt < lock_claim_attempts_max; attempt += 1) {
    try {
      fs.writeFileSync(file, JSON.stringify(mine), { flag: 'wx', mode: 0o600 })
      held_locks.set(file, token)
      return { claimed: true, token }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (stat === undefined) continue
    const read = lock_read(file)
    if (!read.known) return { claimed: false, to: null }
    const holder = read.lock
    if (holder !== null && lock_live(file, holder, now_ms)) {
      return { claimed: false, to: holder.to }
    }
    if (
      holder === null &&
      stat.size === 0 &&
      Math.abs(now_ms - stat.mtimeMs) < lock_write_grace_ms
    ) {
      return { claimed: false, to: null }
    }
    if (!lock_reclaim(file, holder, now_ms)) return { claimed: false, to: holder?.to ?? null }
  }
  const read = lock_read(file)
  return { claimed: false, to: read.known ? (read.lock?.to ?? null) : null }
}

function update_lock_release(directory: string, token: string): void {
  const file = lock_path(directory)
  if (held_locks.get(file) === token) held_locks.delete(file)
  const current = lock_read(file)
  if (
    current.known &&
    current.lock !== null &&
    current.lock.pid === process.pid &&
    current.lock.token === token
  ) {
    fs.rmSync(file, { force: true })
  }
}

function busy_words(to: string | null): string {
  return to === null ? 'An update is already running.' : `An update to ${to} is already running.`
}

function update_busy(directory: string, quiet: boolean, now_ms = Date.now()): string | null {
  const active = update_lock_active(directory, now_ms)
  if (active !== null) return busy_words(active.to)
  if (!quiet) {
    const record = update_record_read(directory)
    if (update_in_flight(record, now_ms) && record.to !== version_here) {
      return busy_words(record.to)
    }
  }
  return null
}

function legacy_context_link(home: string, directory: string, latest: string): void {
  const legacy_release = latest.startsWith('0.') || latest.startsWith('1.')
  if (!legacy_release || path.resolve(directory) !== path.join(home, 'data')) return
  const context = path.join(os.homedir(), 'tldraw-sync')
  const link = path.join(directory, 'home')
  private_folder_ensure(directory)
  private_folder_ensure(context)
  if (fs.lstatSync(link, { throwIfNoEntry: false }) !== undefined) return
  fs.symlinkSync(context, link, 'dir')
}

function plain_file_stat(file: string): boolean {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  return stat !== undefined && stat.isFile() && stat.nlink === 1 && stat.size > 0
}

function plain_dir_stat(folder: string, name: string): boolean {
  const stat = fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false })
  return stat !== undefined && stat.isDirectory()
}

const command_bytes_max = 32 * 1024 * 1024
const command_files_max = 1024
const command_code = /\.(?:js|mjs|cjs)$/iu
const command_ref = new RegExp(
  `["'\`]((?:\\.\\.?\\/|\\/|file:)[^"'\`\\r\\n]*?\\.(?:mjs|js|cjs|node))` +
    `(?:[?#][^"'\`\\r\\n]*)?["'\`]`,
  'gi',
)
const command_load = /(?:require|import)\s*\(\s*["'`]([^"'`\r\n]*)["'`]/gi
const command_import =
  /(?:^|[;\n}])\s*import\s*["'`]([^"'`\r\n]+)["'`]/gim
const command_from =
  /(?:^|[;\n}])\s*(?:import|export)\b[^"'`;\n]*?\bfrom\s*["'`]([^"'`\r\n]+)["'`]/gim

function command_specifier_whole(lib: string, folder: string, ref: string): boolean {
  if (ref.startsWith('node:') || ref.startsWith('bun:')) return true
  const bare = ref.split(/[?#]/u, 1)[0]!
  if (builtinModules.includes(bare)) return true
  let target: string
  if (bare.startsWith('file:')) {
    try {
      target = fileURLToPath(bare)
    } catch {
      return false
    }
  } else if (bare.startsWith('/')) {
    target = path.resolve(bare)
  } else if (bare.startsWith('./') || bare.startsWith('../')) {
    target = path.resolve(folder, bare)
  } else {
    return false
  }
  return target.startsWith(lib + path.sep) && plain_file_stat(target)
}

function command_module_whole(lib: string, file: string): boolean {
  const text = file_text_read(file, command_bytes_max)
  if (text === null) return false
  const folder = path.dirname(file)
  for (const pattern of [command_ref, command_load, command_import, command_from]) {
    for (const match of text.matchAll(pattern)) {
      const ref = (match[1] ?? match[2] ?? '').split(/[?#]/u, 1)[0]!
      if (!command_specifier_whole(lib, folder, ref)) return false
    }
  }
  return true
}

function command_whole(folder: string, command: string): boolean {
  const lib = path.resolve(folder, 'lib')
  if (!plain_file_stat(path.join(lib, command))) return false
  for (const name of fs.readdirSync(folder)) {
    if (name === 'node_modules') return false
    const stat = fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false })
    if (stat === undefined) return false
    if (stat.isDirectory()) continue
    if (!stat.isFile() || stat.nlink !== 1) return false
  }
  const pending = [lib]
  let entries = 0
  while (pending.length > 0) {
    const current = pending.pop()!
    for (const name of fs.readdirSync(current)) {
      entries += 1
      if (entries > command_files_max) return false
      if (name === 'node_modules') return false
      const file = path.join(current, name)
      const stat = fs.lstatSync(file, { throwIfNoEntry: false })
      if (stat === undefined) return false
      if (stat.isDirectory()) {
        pending.push(file)
        continue
      }
      if (!stat.isFile()) {
        if (
          current === lib &&
          name === 'tldraw-sync.mjs' &&
          stat.isSymbolicLink() &&
          fs.readlinkSync(file) === 'yink.mjs'
        ) {
          continue
        }
        return false
      }
      if (stat.nlink !== 1) return false
      if (command_code.test(name) && !command_module_whole(lib, file)) return false
    }
  }
  return true
}

const page_file_bytes_max = 8 * 1024 * 1024
const page_files_max = 128
const page_source_name = /\.(?:js|mjs|css|html|json|webmanifest)$/i
const page_extensions =
  'js|mjs|css|html|json|webmanifest|svg|png|apng|gif|avif|bmp|jpe?g|webp|ico|woff2?|ttf|' +
  'otf|mp3|wav|ogg|oga|flac|opus|m4a|mp4|m4v|mov|webm|ogv|pdf|wasm'
const page_extension = new RegExp(`\\.(?:${page_extensions})$`, 'i')
const external_ref = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|%)/i

function page_ref_target(dist: string, file: string, ref: string): string | null {
  const clean = ref.trim()
  if (clean === '' || external_ref.test(clean)) return null
  const bare = clean.split(/[?#]/, 1)[0]!
  if (!page_extension.test(bare)) return null
  const folder = path.relative(dist, path.dirname(file))
  const at = bare.startsWith('/') ? bare.slice(1) : path.join(folder, bare)
  const resolved = path.resolve(dist, at)
  return resolved.startsWith(dist + path.sep) ? resolved : null
}

function page_text_whole(file: string, text: string, dist: string): boolean {
  const extension = path.extname(file).toLowerCase()
  const patterns: RegExp[] = [/\/assets\/[A-Za-z0-9._~@+/-]+/g]
  if (extension === '.html') {
    patterns.push(/\b(?:src|href|poster)\s*=\s*["']?([^"'\s>]+)/gi)
  } else if (extension === '.css') {
    patterns.push(/url\(\s*["']?([^)'"\s]+)/gi)
  } else if (extension === '.json' || extension === '.webmanifest') {
    patterns.push(/"(?:src|href|url)"\s*:\s*"([^"]*)"/g)
  } else if (extension === '.js' || extension === '.mjs') {
    patterns.push(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)
    patterns.push(/["'](\/[A-Za-z0-9._~@+-]+)["']/g)
  }
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const target = page_ref_target(dist, file, match[1] ?? match[0])
      if (target !== null && !plain_file_stat(target)) return false
    }
  }
  return true
}

const page_compressed_bytes_max = 64 * 1024 * 1024

function page_bytes_read(file: string, bytes_max: number): Buffer | null {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat === undefined || !stat.isFile() || stat.nlink !== 1 || stat.size > bytes_max) return null
  try {
    return fs.readFileSync(file, { flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW })
  } catch {
    return null
  }
}

function page_compressed_whole(file: string): boolean {
  for (const suffix of ['.br', '.gz']) {
    const sidecar = `${file}${suffix}`
    if (fs.lstatSync(sidecar, { throwIfNoEntry: false }) === undefined) continue
    const packed = page_bytes_read(sidecar, page_compressed_bytes_max)
    const plain = page_bytes_read(file, page_compressed_bytes_max)
    if (packed === null || plain === null) return false
    const opts = { maxOutputLength: page_compressed_bytes_max }
    const open = suffix === '.br' ? brotliDecompressSync(packed, opts) : gunzipSync(packed, opts)
    if (!open.equals(plain)) return false
  }
  return true
}

function dist_text_files(folder: string, files: string[]): boolean {
  const pending = [folder]
  while (pending.length > 0) {
    const current = pending.pop()!
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name)
      const stat = fs.lstatSync(file, { throwIfNoEntry: false })
      if (stat === undefined || (!stat.isFile() && !stat.isDirectory())) return false
      if (stat.isDirectory()) pending.push(file)
      else {
        if (!page_compressed_whole(file)) return false
        if (page_source_name.test(entry.name)) {
          files.push(file)
          if (stat.size > page_file_bytes_max || files.length > page_files_max) return false
        }
      }
    }
  }
  return true
}

function lib_whole(folder: string): boolean {
  const lib = path.join(folder, 'lib')
  const pending = [lib]
  while (pending.length > 0) {
    const current = pending.pop()!
    for (const name of fs.readdirSync(current)) {
      const file = path.join(current, name)
      const stat = fs.lstatSync(file, { throwIfNoEntry: false })
      if (stat === undefined) return false
      if (stat.isDirectory()) {
        pending.push(file)
        continue
      }
      if (stat.isFile()) {
        if (stat.nlink !== 1) return false
        continue
      }
      const alias = current === lib && name === 'tldraw-sync.mjs'
      if (alias && stat.isSymbolicLink() && fs.readlinkSync(file) === 'yink.mjs') continue
      return false
    }
  }
  return true
}

const tool_ref = /"tools"\s*,\s*"([^"]+)"/gu
const tool_name = /^[\w.-]+$/u

function tools_named_whole(folder: string, command: string): boolean {
  const text = file_text_read(path.join(folder, 'lib', command), command_bytes_max)
  if (text === null) return true
  for (const match of text.matchAll(tool_ref)) {
    const name = match[1]!
    if (!tool_name.test(name)) return false
    if (!plain_file_stat(path.join(folder, 'tools', name))) return false
  }
  return true
}

function tools_python_whole(folder: string, file: string): boolean {
  const text = file_text_read(file, command_bytes_max)
  if (text === null) return false
  for (const module of tools_python_local) {
    const from = new RegExp(`^\\s*from\\s+${module}(?:[\\s.]|$)`)
    const imported = new RegExp(
      `^\\s*import\\s+(?:[^#]*[\\s,])?${module}(?:[\\s,]|$)`,
    )
    const source = text.split('\n').some((line) => from.test(line) || imported.test(line))
    if (source && !plain_file_stat(path.join(folder, 'tools', `${module}.py`))) return false
  }
  return true
}

function tools_whole(folder: string): boolean {
  for (const command of ['yink.mjs', 'tldraw-sync.mjs']) {
    if (!tools_named_whole(folder, command)) return false
  }
  const tools = path.join(folder, 'tools')
  const root = fs.lstatSync(tools, { throwIfNoEntry: false })
  if (root === undefined) return true
  if (!root.isDirectory()) return false
  const pending = [tools]
  while (pending.length > 0) {
    const current = pending.pop()!
    for (const name of fs.readdirSync(current)) {
      const file = path.join(current, name)
      const stat = fs.lstatSync(file, { throwIfNoEntry: false })
      if (stat === undefined) return false
      if (stat.isDirectory()) {
        pending.push(file)
        continue
      }
      if (!stat.isFile() || stat.nlink !== 1) return false
      if (name.endsWith('.py') && !tools_python_whole(folder, file)) return false
    }
  }
  return true
}

function kept_release_whole(folder: string, version: string): boolean {
  try {
    const manifest = file_text_read(path.join(folder, 'package.json'), 64 * 1024)
    if (manifest === null) return false
    const saved = JSON.parse(manifest) as {
      readonly name?: unknown
      readonly version?: unknown
    }
    if (saved.name !== 'yink' && saved.name !== 'tldraw-sync') return false
    if (saved.version !== version) return false
    const command = saved.name === 'yink' ? 'yink.mjs' : 'tldraw-sync.mjs'
    if (!plain_dir_stat(folder, 'lib')) return false
    if (!lib_whole(folder)) return false
    if (!tools_whole(folder)) return false
    if (!command_whole(folder, command)) return false
    const entry = fs.lstatSync(path.join(folder, 'lib', 'yink.mjs'), {
      throwIfNoEntry: false,
    })
    if (
      command !== 'yink.mjs' &&
      entry !== undefined &&
      !entry.isDirectory() &&
      !command_whole(folder, 'yink.mjs')
    ) {
      return false
    }
    if (!plain_dir_stat(folder, 'dist')) return false
    const dist = path.join(folder, 'dist')
    const html = file_text_read(path.join(dist, 'index.html'), 1024 * 1024)
    if (html === null || html.trim() === '') return false
    const demo = file_text_read(path.join(dist, 'demo.html'), page_file_bytes_max)
    if (demo === null || demo.trim() === '') return false
    const files: string[] = []
    if (!dist_text_files(dist, files)) return false
    for (const file of files) {
      const text = file_text_read(file, page_file_bytes_max)
      if (text === null) return false
      if (!page_text_whole(file, text, dist)) return false
    }
    return true
  } catch {
    return false
  }
}

function stage_owner_alive(folder: string): boolean {
  try {
    const text = file_text_read(path.join(folder, '.staging'), 256)
    if (text === null) return false
    const trimmed = text.trim()
    const space = trimmed.search(/\s/u)
    if (space <= 0) return false
    const pid_text = trimmed.slice(0, space)
    const started = trimmed.slice(space).trim()
    if (!/^\d+$/.test(pid_text) || started === '') return false
    const live = process_started(Number(pid_text), true)
    if (live === null) return false
    if (live === started.replace(/\s+/gu, ' ')) return true
    const entries = fs.readdirSync(folder).filter((entry) => entry !== '.staging')
    if (entries.length > 0) return false
    const live_ms = Date.parse(`${process_started(Number(pid_text))} UTC`)
    const owner_ms = Date.parse(`${started} UTC`)
    if (!Number.isFinite(live_ms) || !Number.isFinite(owner_ms)) return false
    const offset_ms = owner_ms - live_ms
    return (
      offset_ms >= -12 * 60 * 60 * 1000 &&
      offset_ms <= 14 * 60 * 60 * 1000 &&
      offset_ms % 1000 === 0
    )
  } catch {
    return false
  }
}

function folder_holds_boards(folder: string, directory: string): boolean {
  const root = path.resolve(folder)
  const data = path.resolve(directory)
  return (
    data === root ||
    data.startsWith(root + path.sep) ||
    fs.lstatSync(path.join(folder, 'data'), { throwIfNoEntry: false }) !== undefined
  )
}

function kept_release_discard(home: string, version: string, directory: string): void {
  const releases = path.join(home, 'releases')
  const prefix = `${version}.`
  const suffix_chars = 6
  const root = fs.lstatSync(releases, { throwIfNoEntry: false })
  if (root === undefined || !root.isDirectory()) return
  const entries = fs.readdirSync(releases)
  const folders: string[] = []
  for (const entry of entries) {
    if (!entry.startsWith(prefix) || entry.length !== prefix.length + suffix_chars) continue
    const folder = path.join(releases, entry)
    const stat = fs.lstatSync(folder, { throwIfNoEntry: false })
    if (stat === undefined || !stat.isDirectory()) continue
    if (stage_owner_alive(folder)) {
      const manifest = fs.lstatSync(path.join(folder, 'package.json'), { throwIfNoEntry: false })
      if (manifest !== undefined && !kept_release_whole(folder, version)) {
        throw new Error('A kept release being placed is incomplete.')
      }
      continue
    }
    folders.push(folder)
  }
  const whole = new Map(folders.map((folder) => [folder, kept_release_whole(folder, version)]))
  for (const folder of folders) {
    if (whole.get(folder) || !folder_holds_boards(folder, directory)) continue
    throw new Error('A kept release holding the boards is incomplete.')
  }
  const any_whole = [...whole.values()].some(Boolean)
  for (const folder of folders) {
    if (whole.get(folder)) continue
    if (any_whole) {
      fs.rmSync(folder, { recursive: true, force: true })
      continue
    }
    const quarantined = `${folder}.incomplete`
    fs.rmSync(quarantined, { recursive: true, force: true })
    fs.renameSync(folder, quarantined)
  }
}

async function update_apply(
  quiet: boolean,
  home: string,
  directory: string,
  latest: string,
  named: string | undefined,
  kept: string,
  say: (line: string) => void,
): Promise<number> {
  say(`Updating ${version_here} to ${latest}`)
  const record = { from: version_here, to: latest }
  const prior = quiet ? update_record_read(directory) : null
  const handoff = prior?.state === 'updating' && prior.from === version_here ? prior : null
  if (handoff === null || handoff.to !== latest) {
    update_record_write(
      { ...record, state: 'updating', at_ms: handoff?.at_ms ?? Date.now() },
      directory,
    )
  }
  let ran: { code: number; tail: string }
  try {
    const settings_file = named
      ? process.env.YINK_SETTINGS || path.join(home, settings_file_name)
      : settings_prepare(home, directory)
    legacy_context_link(home, directory, latest)
    if (named !== undefined) kept_release_discard(home, named, directory)
    ran = await install_run(quiet, home, settings_file, named)
  } catch (error) {
    try {
      update_record_write(
        { ...record, state: 'failed', at_ms: Date.now(), words: 'The update did not start.' },
        directory,
      )
    } catch {
    }
    throw error
  }

  if (ran.code !== 0) {
    const words = ran.tail.slice(-words_chars_max) || 'The install line did not finish.'
    update_record_write({ ...record, state: 'failed', at_ms: Date.now(), words }, directory)
    say(named ? `Could not update to ${latest}. ${kept}` : `Not updated: still on ${version_here}.`)
    return 1
  }

  update_record_write({ ...record, state: 'done', at_ms: Date.now() }, directory)
  say(`On ${latest}. Agents carry on.`)
  return 0
}

export async function update_main(rest: readonly string[]): Promise<number> {
  const quiet = rest.includes('--from-board')
  const say = (line: string) => {
    if (!quiet) console.log(line)
  }
  const home = install_home(repo_root)
  yink_env(process.env, repo_root)
  const named = quiet ? undefined : rest[0]
  const directory = data_directory() ?? path.join(home, 'data')
  const watch = quiet ? handoff_watch_parse() : null
  if (watch !== null) return update_handoff_watch(home, directory, watch.at_ms)
  const handoff_at_ms = quiet ? handoff_at_parse() : undefined
  const kept = `Your boards are untouched in ${directory}.`
  const refused = update_refused()

  if (refused !== null) {
    say(refused)
    if (named) say(kept)
    if (quiet) update_handoff_fail(directory, refused, handoff_at_ms)
    return 1
  }

  if (named !== undefined && (!version_valid(named) || rest.length !== 1)) {
    say(`Use yink update or name a release, like yink update 1.13.0. ${kept}`)
    return 1
  }

  const busy = update_busy(directory, quiet)
  if (busy !== null) {
    say(busy)
    return 1
  }

  const latest = named ?? (await version_latest())

  if (latest === null) {
    say('The latest release did not answer. Check the internet connection, then run this again.')
    if (quiet) {
      update_handoff_fail(directory, 'The latest release did not answer. Try again.', handoff_at_ms)
    }
    return 1
  }

  if (latest === version_here || (named === undefined && !version_newer(latest, version_here))) {
    say(named ? `Already on ${named}.` : `On ${version_here}, the latest. Nothing to do.`)
    if (quiet) update_handoff_fail(directory, `On ${version_here}, the latest.`, handoff_at_ms)
    return 0
  }

  const again = update_busy(directory, quiet)
  if (again !== null) {
    say(again)
    return 1
  }

  const lock_directory = update_lock_directory(home, directory)
  const claim = update_lock_claim(lock_directory, latest, handoff_at_ms)
  if (!claim.claimed) {
    say(busy_words(claim.to))
    return 1
  }

  try {
    return await update_apply(quiet, home, directory, latest, named, kept, say)
  } finally {
    update_lock_release(lock_directory, claim.token)
  }
}

function settings_prepare(home: string, directory: string): string {
  const folder = fs.existsSync(path.join(home, '.git')) ? directory : home
  const file = process.env.YINK_SETTINGS || path.join(folder, settings_file_name)
  settings_write(file, settings_collect(process.env, directory, file))
  return file
}

async function response_text_bounded(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > install_script_bytes_max) return null
  if (response.body === null) return null
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > install_script_bytes_max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(merged)
}

async function install_fetch(url: string): Promise<string | null> {
  try {
    let text: string | null
    if (url.startsWith('file://')) {
      text = file_text_read(fileURLToPath(new URL(url)), install_script_bytes_max)
    } else {
      const parsed = new URL(url)
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
      const response = await fetch(parsed, {
        signal: AbortSignal.timeout(install_fetch_timeout_ms),
      })
      if (!response.ok) return null
      text = await response_text_bounded(response)
    }
    return text !== null && text.trim() !== '' ? text : null
  } catch {
    return null
  }
}

const session_env_keys = [
  'PATH',
  'HOME',
  'XDG_CONFIG_HOME',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
] as const

function launch_env(settings_file: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { YINK_SETTINGS: settings_file }
  for (const key of session_env_keys) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  return env
}

function install_env(home: string, settings_file: string, quiet: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = quiet ? launch_env(settings_file) : {}
  if (!quiet) {
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !setting_key_valid(key)) env[key] = value
    }
  }
  env.YINK_SETTINGS = settings_file
  env.YINK_HOME = home
  env.TLDRAW_SYNC_HOME = home
  return env
}

async function install_run(
  quiet: boolean,
  home: string,
  settings_file: string,
  named?: string,
): Promise<{ code: number; tail: string }> {
  const script = await install_fetch(install_url())
  if (script === null) return { code: 1, tail: 'The install line did not download.' }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-'))
  const script_file = path.join(temp, 'install.sh')
  fs.writeFileSync(script_file, install_script_durable(script), { mode: 0o600 })
  try {
    const child = spawn('/bin/sh', named ? [script_file, named] : [script_file], {
      env: install_env(home, settings_file, quiet),
      stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    })
    let tail = ''
    const keep = (chunk: Buffer) => {
      tail = (tail + chunk.toString('utf8')).slice(-4 * words_chars_max)
    }
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    const code = await new Promise<number>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      let settled = false
      const end = (code: number | null) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        resolve(code ?? 1)
      }
      child.once('close', end)
      child.once('exit', (code) => {
        if (settled || timer !== undefined) return
        timer = setTimeout(() => {
          child.stdout?.destroy()
          child.stderr?.destroy()
          end(code)
        }, install_close_ms)
      })
      child.once('error', () => end(1))
    })
    const plain = tail.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '\n')
    const lines = plain
      .split('\n')
      .map((one) => one.trim())
      .filter(Boolean)
    return { code, tail: lines.slice(-2).join(' ') }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

function update_handoff_fail(directory: string, words: string, handoff_at_ms?: number): void {
  if (update_lock_active(directory) !== null) return
  const record = update_record_read(directory)
  if (record?.state !== 'updating' || record.from !== version_here) return
  if (handoff_at_ms !== undefined && record.at_ms !== handoff_at_ms) {
    const stale = update_lock_read(directory)
    if (!stale.known || stale.lock === null) return
    if (stale.lock.handoff_at_ms !== handoff_at_ms || stale.lock.at_ms < record.at_ms) return
  }
  try {
    update_record_write(
      { ...record, state: 'failed', at_ms: Date.now(), words: words.slice(0, words_chars_max) },
      directory,
    )
  } catch {
  }
}

const handoff_watch_key = 'UPDATE_HANDOFF_MS'
const handoff_at_key = 'UPDATE_HANDOFF_AT_MS'

function handoff_at_parse(): number | undefined {
  const raw = process.env[handoff_at_key]
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined
  const at_ms = Number(raw)
  return Number.isSafeInteger(at_ms) ? at_ms : undefined
}

function handoff_watch_parse(): { readonly at_ms?: number } | null {
  const raw = process.env[handoff_watch_key]
  if (raw === undefined) return null
  if (raw === 'any') return {}
  if (!/^\d+$/.test(raw)) return null
  const at_ms = Number(raw)
  return Number.isSafeInteger(at_ms) ? { at_ms } : null
}

async function update_handoff_watch(
  home: string,
  directory: string,
  handoff_at_ms?: number,
): Promise<number> {
  const settings_file = process.env.YINK_SETTINGS || path.join(home, settings_file_name)
  const env = launch_env(settings_file)
  if (handoff_at_ms !== undefined) env[handoff_at_key] = String(handoff_at_ms)
  const child = spawn(process.execPath, [cli_entry, 'update', '--from-board'], {
    cwd: home,
    env,
    stdio: 'ignore',
  })
  const code = await new Promise<number>((resolve) => {
    let settled = false
    const done = (value: number) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    child.on('error', () => done(1))
    child.on('exit', (exit) => done(exit ?? 1))
  })
  if (code !== 0) {
    update_handoff_fail(directory, 'The update did not start.', handoff_at_ms)
  }
  return code
}

export function update_launch(handoff_at_ms?: number): void {
  const home = install_home(repo_root)
  const directory = data_directory() ?? path.join(home, 'data')
  const settings_file = settings_prepare(home, directory)
  const base_env = launch_env(settings_file)
  const handoff_env = handoff_at_ms === undefined ? 'any' : String(handoff_at_ms)
  const direct_env: NodeJS.ProcessEnv = { ...base_env, [handoff_watch_key]: handoff_env }
  const argv = [process.execPath, cli_entry, 'update', '--from-board']
  const scoped = process.platform === 'linux' && fs.existsSync('/run/systemd/system')
  const failed = () => update_handoff_fail(directory, 'The update did not start.', handoff_at_ms)

  if (!scoped) {
    apart(argv, direct_env, home, failed)
    return
  }

  const unit_env: NodeJS.ProcessEnv = { ...base_env, [handoff_watch_key]: handoff_env }
  const unit_keys = [
    'PATH',
    'HOME',
    'XDG_CONFIG_HOME',
    'YINK_SETTINGS',
    handoff_watch_key,
  ] as const
  const carried = unit_keys
    .filter((name) => unit_env[name] !== undefined)
    .map((name) => `--setenv=${name}=${unit_env[name]}`)
  const unit = [
    'systemd-run', '--user', '--quiet', '--collect', '--property=Type=exec',
    ...carried, '--', ...argv,
  ]
  apart(unit, unit_env, home, () => apart(argv, direct_env, home, failed))
}

function apart(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  failed: () => void,
): void {
  assert(argv.length > 0, 'a program is named')
  const child = spawn(argv[0]!, argv.slice(1), {
    cwd,
    detached: true,
    stdio: 'ignore',
    env,
  })
  let settled = false
  const fail = () => {
    if (settled) return
    settled = true
    failed()
  }
  child.on('error', fail)
  child.on('exit', (code) => {
    if (code !== 0) fail()
  })
  child.unref()
}
