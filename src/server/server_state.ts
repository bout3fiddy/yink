import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { private_folder_ensure } from '../runtime/feed_fs'
import { process_arguments } from '../runtime/runtime'
import { file_create_exclusive, file_remove } from './storage'

export type ServerState = { readonly pid: number; readonly port: number }

export type Claim = { kind: 'claimed' } | { kind: 'held'; state: ServerState }

const state_file_name = 'server.json'
const state_size_bytes_max = 4096
const claim_attempts_count_max = 3

function read_state_file(file: string, second_name: boolean): string | null {
  assert(path.isAbsolute(file), 'the state file is named by its whole path')
  assert(state_size_bytes_max > 0, 'a byte limit is positive')
  let descriptor: number
  try {
    descriptor = fs.openSync(
      file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW,
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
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

export function server_state_claim(data_directory: string, state: ServerState): Claim {
  assert(path.isAbsolute(data_directory), 'data directory is an absolute path')
  assert(state.pid === process.pid, 'a process claims only for itself')
  fs.mkdirSync(data_directory, { recursive: true, mode: 0o700 })
  private_folder_ensure(data_directory)
  const file = path.join(data_directory, state_file_name)

  for (let attempt = 0; attempt < claim_attempts_count_max; attempt += 1) {
    if (file_create_exclusive(file, `${JSON.stringify(state)}\n`)) return { kind: 'claimed' }
    const holder = state_parse(read_state_file(file, false))
    if (holder !== null && holder.pid !== process.pid && process_is_board(holder.pid)) {
      return { kind: 'held', state: holder }
    }
    file_remove(file)
  }
  throw new Error(`${file} keeps reappearing. Another board may be starting; try again.`)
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
