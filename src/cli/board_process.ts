import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert } from '../shared/assert'
import { run_sync } from '../runtime/runtime'
import { private_folder_ensure } from '../runtime/feed_fs'
import { install_home } from '../runtime/yink_env'
import { folder_use } from './context_files'

const module_file = fileURLToPath(import.meta.url)
export const built = !module_file.endsWith('.ts')
export const repo_root = path.resolve(path.dirname(module_file), built ? '..' : '../..')
export const home_root = install_home(repo_root)
export const static_directory = path.join(repo_root, 'dist')
export const cli_entry = built ? module_file : path.join(repo_root, 'src', 'cli', 'main.ts')

type Helper = 'rtc' | 'png'
export const native_target = process.platform + '-' + process.arch

export function native_program(name: Helper, root = repo_root): string | undefined {
  assert(['rtc', 'png'].includes(name), 'a known helper')
  assert(path.isAbsolute(root), 'an installation has an absolute address')
  try {
    let file = fs.realpathSync(root)
    const uid = process.getuid?.()
    for (const piece of ['lib', 'native', native_target, 'yink-' + name]) {
      file = path.join(file, piece)
      const info = fs.lstatSync(file)
      if (info.uid !== uid && info.uid !== 0) return
      if (info.isSymbolicLink() || (info.mode & 0o022) !== 0) return
      if (piece.startsWith('yink-') && !info.isFile()) return
    }
    fs.accessSync(file, fs.constants.X_OK)
    return file
  } catch {
    return undefined
  }
}

export function data_directory(): string {
  const given = process.env.BOARD_DATA_DIR
  return path.resolve(given === undefined || given === '' ? path.join(home_root, 'data') : given)
}

export function port_from_env(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.TLDRAW_SYNC_PORT ?? env.YINK_PORT
  if (raw === undefined || !/^\d+$/.test(raw)) return null
  const port = Number(raw)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
}

export function sources_uncommitted(root = repo_root): string[] {
  if (built || !fs.existsSync(path.join(root, '.git'))) return []

  const status = run_sync(['git', 'status', '--porcelain', '--', 'src'], {
    cwd: root,
    timeout_ms: 5000,
  })

  if (status.exit_code !== 0) return []

  return status.stdout.split('\n').filter(Boolean).map((line) => line.slice(3))
}

const sources_named_max = 10

export function sources_warning(changed: readonly string[], root: string): string | null {
  if (changed.length === 0) return null

  const named = changed.slice(0, sources_named_max).map((file) => `    ${file}`)
  const more = changed.length - named.length
  const lines = [
    `WARNING: this board runs ${root} with ${changed.length} uncommitted change` +
      `${changed.length === 1 ? '' : 's'} under src/.`,
    'Every agent host and listener it starts runs this tree as it stands, mid-edit too.',
    ...named,
    ...(more > 0 ? [`    and ${more} more`] : []),
    'Commit them, or run the board from a clean worktree.',
  ]
  return lines.join('\n')
}

export function log_file(directory: string): string {
  return path.join(directory, 'server.log')
}

export function installed(): boolean {
  return built || fs.existsSync(path.join(repo_root, 'node_modules', 'tldraw', 'package.json'))
}

const build_inputs = ['index.html', 'vite.config.ts', 'package.json', 'bun.lock', 'public',
  'src/client', 'src/shared']
const build_input_files_count_max = 10_000

export function build_stale(): boolean {
  const page = path.join(static_directory, 'index.html')
  if (!fs.existsSync(page)) return true
  if (built) return false
  const built_ms = fs.statSync(page).mtimeMs
  const pending = build_inputs.map((input) => path.join(repo_root, input))
  let files_count = 0

  while (pending.length > 0) {
    const file = pending.pop() as string
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (stat === undefined) continue
    files_count += 1
    assert(files_count <= build_input_files_count_max, 'build inputs are bounded')
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(file)) pending.push(path.join(file, entry))
    } else if (stat.mtimeMs > built_ms) {
      return true
    }
  }
  return false
}

export function build(): { ok: true } | { ok: false; output: string } {
  assert(!built, 'a release comes with its page built')
  const result = run_sync([process.execPath, 'run', 'build', '--logLevel', 'warn'], {
    cwd: repo_root,
  })
  if (result.exit_code === 0) return { ok: true }
  const output = `${result.stdout}${result.stderr}`
  return { ok: false, output: output.trim().split('\n').slice(-20).join('\n') }
}

export async function port_free(port: number): Promise<boolean> {
  assert(Number.isInteger(port) && port > 0 && port < 65536, 'port fits sixteen bits')
  const release = await port_hold(port)
  let answered = false
  for (const host of ['127.0.0.1', '::1']) {
    answered = answered || await port_answers(host, port)
  }
  await release()
  if (answered) return false
  return (await port_listen(port)) !== null
}

export async function port_any(): Promise<number> {
  for (let tries = 0; tries < port_any_tries_max; tries++) {
    const port = port_any_first + Math.floor(Math.random() * (port_any_last - port_any_first + 1))
    if (await port_free(port)) return port
  }
  throw new Error('No free port was found for the board. Choose one with --port.')
}

const port_any_first = 49152
const port_any_last = 65535
const port_any_tries_max = 64

export function port_answers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

export function port_hold(port: number): Promise<() => Promise<void>> {
  return new Promise((resolve) => {
    const holder = net.createServer((caller) => caller.destroy())
    holder.once('error', () => resolve(async () => {}))
    holder.listen(port, port_hold_address, () => {
      resolve(() => new Promise((released) => holder.close(() => released())))
    })
  })
}

const port_hold_address = '127.0.0.2'

function port_listen(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const listener = net.createServer((caller) => caller.destroy())
    listener.once('error', () => resolve(null))
    listener.listen(port, '0.0.0.0', () => {
      const address = listener.address() as net.AddressInfo
      listener.close(() => resolve(address.port))
    })
  })
}

export type Spawned =
  | { ok: true; pid: number; exited: () => boolean }
  | { ok: false }

const log_read_bytes_max = 64 * 1024

function log_path(directory: string): string {
  return path.join(directory, 'server.log')
}

function log_open(directory: string): number {
  private_folder_ensure(directory)
  const linked = fs.lstatSync(directory).isSymbolicLink()
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT |
    (linked ? fs.constants.O_EXCL : 0) |
    fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  let descriptor: number | null = null
  try {
    descriptor = fs.openSync(log_path(directory), flags, 0o600)
    const stat = fs.fstatSync(descriptor)
    const uid = process.getuid?.()
    const plain = stat.isFile() && stat.nlink === 1 && (uid === undefined || stat.uid === uid)
    if (!plain) throw new Error('server.log is not an ordinary file')
    fs.ftruncateSync(descriptor, 0)
    return descriptor
  } catch (error) {
    if (descriptor !== null) fs.closeSync(descriptor)
    throw error
  }
}

function log_read(file: string): string | null {
  let descriptor: number | null = null
  try {
    const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    descriptor = fs.openSync(file, flags)
    const stat = fs.fstatSync(descriptor)
    const uid = process.getuid?.()
    if (!stat.isFile() || stat.nlink !== 1 || (uid !== undefined && stat.uid !== uid)) {
      return null
    }
    const size = Math.min(stat.size, log_read_bytes_max)
    const bytes = Buffer.allocUnsafe(size)
    let count = 0
    while (count < size) {
      const read = fs.readSync(descriptor, bytes, count, size - count, stat.size - size + count)
      if (read === 0) break
      count += read
    }
    return bytes.toString('utf8', 0, count)
  } catch {
    return null
  } finally {
    if (descriptor !== null) fs.closeSync(descriptor)
  }
}
export function server_spawn(port: number, directory: string): Spawned {
  assert(Number.isInteger(port) && port > 0, 'a background board has a definite port')
  let log: number
  try {
    log = log_open(directory)
  } catch {
    return { ok: false }
  }
  const child = spawn(process.execPath, [cli_entry, 'serve', '--port', String(port)], {
    cwd: home_root,
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, BOARD_DATA_DIR: directory },
  })
  fs.closeSync(log)
  let exited = false
  child.on('exit', () => {
    exited = true
  })
  child.on('error', () => {
    exited = true
  })
  child.unref()
  if (child.pid === undefined) return { ok: false }
  return { ok: true, pid: child.pid, exited: () => exited }
}

export function log_tail(directory: string): string {
  try {
    const text = folder_use([directory], (held) =>
      log_read(path.join(held, 'server.log')),
    ) ?? ''
    return text.trim().split('\n').slice(-10).join('\n')
  } catch {
    return ''
  }
}

export function browser_open(url: string): boolean {
  assert(url.startsWith('http://'), 'only the board is ever opened')
  const command = process.platform === 'darwin' ? 'open'
    : process.platform === 'linux' ? 'xdg-open'
      : null
  if (command === null) return false
  return run_sync([command, url]).exit_code === 0
}
