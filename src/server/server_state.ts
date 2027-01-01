import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { assert } from '../shared/assert'
import { private_folder_ensure } from '../runtime/feed_fs'
import { process_arguments } from '../runtime/runtime'
import { blob_files, file_remove, file_replace } from './storage'

export type ServerState = { readonly pid: number; readonly port: number }

export type Claim = { kind: 'claimed' } | { kind: 'held'; state: ServerState }

const state_file_name = 'server.json'
const state_size_bytes_max = 4096
const claim_lock_name = '.server-claim-lock'
const claim_lock_attempts_count_max = 400
const claim_lock_wait_ms = 5
const claim_lock_wait_cell = new Int32Array(new SharedArrayBuffer(4))

function read_state_file(file: string, second_name: boolean): string | null {
  assert(path.isAbsolute(file), 'the state file is named by its whole path')
  assert(state_size_bytes_max > 0, 'a byte limit is positive')
  let descriptor: number
  try {
    descriptor = fs.openSync(
      file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW,
    )
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ELOOP') return null
    throw error
  }
  try {
    const stat = fs.fstatSync(descriptor)
    const uid = process.getuid?.()
    if (!stat.isFile()) return null
    if (uid !== undefined && stat.uid !== uid) return null
    if (stat.nlink !== 1 && !second_name) return null
    if (stat.size > state_size_bytes_max) return null
    const buffer = Buffer.alloc(state_size_bytes_max + 1)
    let size = 0
    while (size < buffer.length) {
      const read = fs.readSync(descriptor, buffer, size, buffer.length - size, null)
      if (read <= 0) break
      size += read
    }
    if (size > state_size_bytes_max) return null
    return buffer.subarray(0, size).toString('utf8')
  } finally {
    fs.closeSync(descriptor)
  }
}

const state_parse = (text: string | null): ServerState | null => {
  if (text === null) return null
  assert(text.length <= state_size_bytes_max, 'the state text stays within its bound')
  try {
    const parsed = JSON.parse(text) as Partial<ServerState>
    if (!Number.isInteger(parsed.pid) || !Number.isInteger(parsed.port)) return null
    const state = { pid: parsed.pid as number, port: parsed.port as number }
    if (state.pid <= 0 || state.port <= 0 || state.port >= 65536) return null
    assert(Number.isInteger(state.pid), 'a valid state names a process')
    return state
  } catch {
    return null
  }
}

export function server_state_read(
  data_directory: string,
  access: { readonly second_name?: true } = {},
): ServerState | null {
  assert(path.isAbsolute(data_directory), 'data directory is an absolute path')
  const file = path.join(data_directory, state_file_name)
  try {
    return state_parse(read_state_file(file, access.second_name === true))
  } catch {
    return null
  }
}

function claim_lock_remove(lock_directory: string, owner_name: string | null): void {
  assert(path.isAbsolute(lock_directory), 'the claim lock is absolute')
  assert(owner_name === null || owner_name.length > 0, 'a lock owner has a name')
  if (owner_name !== null) blob_files.rm_sync(path.join(lock_directory, owner_name))
  try {
    blob_files.rmdir_sync(lock_directory)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (!['ENOENT', 'ENOTEMPTY', 'ENOTDIR', 'EEXIST'].includes(code ?? '')) throw error
  }
}

function claim_lock_settle(lock_directory: string): 'live' | 'free' {
  assert(path.isAbsolute(lock_directory), 'the claim lock is absolute')
  assert(path.basename(lock_directory) === claim_lock_name, 'only the claim lock is settled')
  let entries: string[]
  try {
    entries = blob_files.readdir_sync(lock_directory)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return 'free'
    if (code === 'ENOTDIR') throw new Error(`${lock_directory} is not a claim lock.`)
    throw error
  }
  if (entries.length > 1) {
    throw new Error(`${lock_directory} holds files this board did not write.`)
  }
  const owner_name = entries[0] ?? null
  if (owner_name !== null) {
    const owner_path = path.join(lock_directory, owner_name)
    const owner_stat = blob_files.lstat_sync(owner_path)
    if (owner_stat !== null) {
      if (!owner_stat.is_file || owner_stat.nlink !== 1 || owner_stat.size > 64) {
        throw new Error(`${lock_directory} holds files this board did not write.`)
      }
      const text = new TextDecoder().decode(blob_files.read_bytes_sync(owner_path)).trim()
      const pid = Number(text)
      if (!Number.isInteger(pid) || pid <= 0) {
        throw new Error(`${lock_directory} holds files this board did not write.`)
      }
      if (pid !== process.pid && process_alive(pid) && process_is_board(pid)) return 'live'
    }
  }
  claim_lock_remove(lock_directory, owner_name)
  return 'free'
}

function claim_lock_temp_make(data_directory: string): { directory: string; owner_name: string } {
  assert(path.isAbsolute(data_directory), 'the data directory is absolute')
  assert(data_directory.length > 0, 'the data directory has a name')
  const id = randomUUID()
  const directory = path.join(data_directory, `${claim_lock_name}.${process.pid}.${id}`)
  const owner_name = `owner-${process.pid}-${id}`
  blob_files.mkdir_sync(directory)
  try {
    file_replace(directory, owner_name, new TextEncoder().encode(`${process.pid}\n`))
  } catch (error) {
    blob_files.rm_sync(directory, true)
    throw error
  }
  return { directory, owner_name }
}

function claim_lock_acquire(data_directory: string): { directory: string; owner_name: string } {
  assert(path.isAbsolute(data_directory), 'the data directory is absolute')
  assert(claim_lock_attempts_count_max > 0, 'claim lock attempts are bounded')
  const lock_directory = path.join(data_directory, claim_lock_name)
  for (let attempt = 0; attempt < claim_lock_attempts_count_max; attempt += 1) {
    const temp = claim_lock_temp_make(data_directory)
    try {
      blob_files.rename_sync(temp.directory, lock_directory)
      return { directory: lock_directory, owner_name: temp.owner_name }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      const busy = ['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM', 'EACCES'].includes(code ?? '')
      if (!busy) throw error
    } finally {
      blob_files.rm_sync(temp.directory, true)
    }
    if (claim_lock_settle(lock_directory) === 'live') {
      Atomics.wait(claim_lock_wait_cell, 0, 0, claim_lock_wait_ms)
    }
  }
  throw new Error(`${lock_directory} keeps reappearing. Another board may be starting; try again.`)
}

export function server_state_claim(data_directory: string, state: ServerState): Claim {
  assert(path.isAbsolute(data_directory), 'data directory is an absolute path')
  assert(state.pid === process.pid, 'a process claims only for itself')
  fs.mkdirSync(data_directory, { recursive: true, mode: 0o700 })
  private_folder_ensure(data_directory)
  const file = path.join(data_directory, state_file_name)
  const current = state_parse(read_state_file(file, false))
  if (current !== null && current.pid !== process.pid && process_is_board(current.pid)) {
    return { kind: 'held', state: current }
  }
  const lock = claim_lock_acquire(data_directory)
  try {
    const holder = state_parse(read_state_file(file, false))
    if (holder !== null && holder.pid !== process.pid && process_is_board(holder.pid)) {
      return { kind: 'held', state: holder }
    }
    const bytes = new TextEncoder().encode(`${JSON.stringify(state)}\n`)
    file_replace(data_directory, state_file_name, bytes)
    return { kind: 'claimed' }
  } finally {
    claim_lock_remove(lock.directory, lock.owner_name)
  }
}

export function server_state_release(data_directory: string): void {
  assert(path.isAbsolute(data_directory), 'data directory is an absolute path')
  const state = server_state_read(data_directory)
  if (state === null || state.pid !== process.pid) return
  assert(state.pid === process.pid, 'a process releases only its own claim')
  file_remove(path.join(data_directory, state_file_name))
}

export function process_alive(pid: number): boolean {
  assert(Number.isInteger(pid), 'pid is an integer')
  assert(pid > 0, 'pid is positive')
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const board_entry_names = new Set([
  'yink', 'yink.mjs', 'tldraw-sync', 'tldraw-sync.mjs',
])

export function process_is_board(pid: number): boolean {
  assert(Number.isInteger(pid), 'pid is an integer')
  assert(pid > 0, 'pid is positive')
  const args = process_arguments(pid)
  if (args === null) return false
  for (let at = 0; at + 1 < args.length; at += 1) {
    const entry = args[at]!.replaceAll('\\', '/')
    const name = path.basename(entry)
    const source = entry === 'src/cli/main.ts' || entry === 'src/cli/release.ts'
      || entry.endsWith('/src/cli/main.ts') || entry.endsWith('/src/cli/release.ts')
    const board = board_entry_names.has(name) || source
    const plausible = at <= 1 || entry.includes('/') || args[at - 1]!.includes('/')
    const flagged = args.slice(0, at).some((arg) => arg.startsWith('-'))
    if (args[at + 1] === 'serve' && board && plausible && !flagged) return true
  }
  return false
}
