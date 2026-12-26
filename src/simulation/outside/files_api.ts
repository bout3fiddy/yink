// The runtime's own file calls (`node:fs`), for one running program on one computer's disk. Yink
// calls these as it would the real ones. A call never made before fails as not simulated, so
// nothing passes for tested that was not.

import path from 'node:path'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { assert } from '../../shared/assert'
import { allowed, device_number, file_error, type FileNode, type Files } from './files'
import type { Clock } from './clock'

// What a program is to its files. `changing` is told of each change before it is made, and may
// refuse it, or stop the program there; `changed` may stop it just after.
export type Caller = {
  readonly uid: number
  readonly gone: boolean
  umask: number
  cwd: string
  check(): void
  changing(what: string, file: string, grows: boolean): void
  changed(what: string, file: string): void
  output(fd: number, bytes: Uint8Array): void
  // It waits for something that never comes: with all it does, or with one call it left to go on.
  waits_for_ever?(file: string, only_this: boolean): void
  // Waits in the middle of its work until a moment, but only so long. Whether it is reached then.
  waits?(until_ms: number, most_ms: number): boolean
  // Takes what was put in from outside, as much as fits, and nothing once that has ended.
  input_read?(into: Uint8Array): number
  // What its input is: a pipe from whoever started it, or a device such as a terminal.
  readonly input_kind?: 'pipe' | 'device'
  // What the person types at the terminal it has, line by line. Not there without a terminal.
  readonly typed?: string[]
}

type Name = string | URL | Uint8Array
type Options = Record<string, unknown> | string | null | undefined
type Calls = Record<string, (...args: never[]) => unknown>
export type Open = {
  node: FileNode
  folder: FileNode | null
  name: string
  file: string
  at: number
  reads: boolean
  writes: boolean
  appends: boolean
  // It was come to by a link that leads astray.
  astray: Files['followed']
}

// Thrown out of a call that never comes back.
class Waits extends Error {}

const constants = {
  F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_NONBLOCK: 4,
  O_APPEND: 8, O_SYNC: 128, O_NOFOLLOW: 256, O_CREAT: 512, O_TRUNC: 1024, O_EXCL: 2048,
  O_DIRECTORY: 1048576, COPYFILE_EXCL: 1, COPYFILE_FICLONE: 2, COPYFILE_FICLONE_FORCE: 4,
  S_IFMT: 61440, S_IFREG: 32768, S_IFDIR: 16384, S_IFLNK: 40960, S_IFSOCK: 0o140000,
  S_IFIFO: 0o010000,
}
const flags_named: Record<string, number> = {
  r: 0, 'r+': 2, rs: 128, w: 1 | 512 | 1024, wx: 1 | 512 | 1024 | 2048, xw: 1 | 512 | 1024 | 2048,
  'w+': 2 | 512 | 1024, 'wx+': 2 | 512 | 1024 | 2048, a: 1 | 8 | 512, ax: 1 | 8 | 512 | 2048,
  'a+': 2 | 8 | 512, 'ax+': 2 | 8 | 512 | 2048,
}
const mode_of = (mode: unknown, otherwise: number) =>
  typeof mode === 'number' ? mode : typeof mode === 'string' ? parseInt(mode, 8) : otherwise
const options_of = (options: Options): Record<string, unknown> =>
  typeof options === 'string' ? { encoding: options } : options ?? {}
const read_as = (bytes: Uint8Array, encoding: unknown) => {
  const copy = Buffer.from(bytes)
  return typeof encoding === 'string' && encoding !== 'buffer'
    ? copy.toString(encoding as BufferEncoding) : copy
}
const bytes_of = (data: unknown, encoding?: unknown): Uint8Array => {
  if (typeof data === 'string') return Buffer.from(data, encoding as BufferEncoding)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  assert(ArrayBuffer.isView(data), 'a file is written as text or bytes')
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
}

export class Stats {
  readonly dev = device_number
  readonly ino: number
  readonly mode: number
  readonly nlink: number
  readonly uid: number
  readonly gid = 20
  readonly rdev = 0
  readonly size: number
  readonly blksize = 4096
  readonly blocks: number
  readonly atimeMs: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly birthtimeMs: number

  constructor(private readonly node: FileNode) {
    const kind = { file: constants.S_IFREG, folder: constants.S_IFDIR, link: constants.S_IFLNK }
    this.ino = node.ino
    this.mode = (node.socket ? constants.S_IFSOCK : node.pipe ? constants.S_IFIFO
      : kind[node.kind]) | node.mode
    this.nlink = node.kind === 'folder' ? 2 : node.nlink
    this.uid = node.uid
    this.size = node.size
    this.blocks = Math.ceil(node.size / 512)
    this.atimeMs = node.atime_ms
    this.mtimeMs = node.mtime_ms
    this.ctimeMs = node.ctime_ms
    this.birthtimeMs = node.birth_ms
  }

  get atime() { return new Date(this.atimeMs) }
  get mtime() { return new Date(this.mtimeMs) }
  get ctime() { return new Date(this.ctimeMs) }
  get birthtime() { return new Date(this.birthtimeMs) }
  isFile() { return this.node.kind === 'file' && !this.node.socket && !this.node.pipe }
  isDirectory() { return this.node.kind === 'folder' }
  isSymbolicLink() { return this.node.kind === 'link' }
  isFIFO() { return this.node.pipe }
  isSocket() { return this.node.socket }
  isBlockDevice() { return false }
  isCharacterDevice() { return false }
}

// What is told of a program's own input, which is no file.
class InputStats {
  readonly size = 0
  constructor(private readonly kind: 'pipe' | 'device') {}
  isFile() { return false }
  isDirectory() { return false }
  isSymbolicLink() { return false }
  isFIFO() { return false }
  // Node and Bun make the pipes to the programs they start of sockets.
  isSocket() { return this.kind === 'pipe' }
  isBlockDevice() { return false }
  isCharacterDevice() { return this.kind === 'device' }
}

class Entry {
  private readonly kind: FileNode['kind'] | 'pipe' | 'socket'
  constructor(readonly name: string, readonly parentPath: string, node: FileNode) {
    this.kind = node.pipe ? 'pipe' : node.socket ? 'socket' : node.kind
  }
  get path() { return this.parentPath }
  isFile() { return this.kind === 'file' }
  isDirectory() { return this.kind === 'folder' }
  isSymbolicLink() { return this.kind === 'link' }
  isFIFO() { return this.kind === 'pipe' }
  isSocket() { return this.kind === 'socket' }
  isBlockDevice() { return false }
  isCharacterDevice() { return false }
}

const opens_max = 4096

export class FilesApi {
  private readonly opened = new Map<number, Open>()
  private readonly terminals = new Set<number>()
  private descriptors = 2
  private temporaries = 0
  readonly api: Record<string, unknown>

  constructor(
    private readonly files: Files,
    private readonly caller: Caller,
    private readonly clock: Clock,
    private readonly random_name: () => string,
    // How long a call that answers later takes, until it is done and until that is told.
    private readonly delay_ms: () => number,
    private readonly owner: { gone: boolean; enter(run: () => void): void },
  ) {
    this.api = this.api_make()
  }

  private name(given: Name): string {
    this.caller.check()
    this.files.followed = null
    const text = given instanceof URL ? fileURLToPath(given)
      : typeof given === 'string' ? given : Buffer.from(given).toString('utf8')
    const file = path.isAbsolute(text) ? text : path.join(this.caller.cwd, text)
    return text.endsWith('/') && !file.endsWith('/') ? `${file}/` : file
  }

  // A call that answers later. What it does is done at some moment after it was asked, and in any
  // order with others asked meanwhile.
  private answers_later = false
  private later<T>(call: () => T): Promise<T> {
    this.caller.check()
    return new Promise((resolve, reject) => {
      const told = (tell: () => void) => this.clock.after(this.delay_ms(), this.owner, tell)
      told(() => {
        try {
          this.answers_later = true
          const made = call()
          told(() => resolve(made))
        } catch (error) {
          if (error instanceof Waits) return
          if (!this.owner.gone) told(() => reject(error as Error))
        } finally {
          this.answers_later = false
        }
      })
    })
  }

  // Every change passes here, so a run can stop the program, or fill the disk, at any one.
  private change<T>(what: string, file: string, grows: boolean, make: () => T): T {
    this.caller.changing(what, file, grows)
    this.led(what, file)
    const made = make()
    this.caller.changed(what, file)
    return made
  }

  // What it reads or changes is somewhere else than its name says.
  private led(what: string, file: string, astray = this.files.followed): void {
    if (astray === null) return
    // The name alone is taken away, and the file has its first one still.
    if (typeof astray === 'string' && ['unlink', 'rename', 'link'].includes(what)) return
    const at = typeof astray === 'string' ? astray : this.files.real(file)
    this.files.on_astray?.(what, file, at, this.owner)
    this.files.followed = null
  }

  private looked(what: string, { folder, name }: { folder: FileNode; name: string }): void {
    this.files.on_look?.(what, folder, name, this.owner)
  }

  // A pipe is opened once somebody opens its other end, which nobody does.
  private pipe_opened(file: string, how: number, flags: number): void {
    if (how === 2 || (how === 0 && flags & constants.O_NONBLOCK)) return
    if (flags & constants.O_NONBLOCK) throw file_error('ENXIO', 'open', file)
    this.caller.waits_for_ever?.(file, this.answers_later)
    throw new Waits(`${file} is never opened`)
  }

  private find(file: string, syscall: string, follow = true) {
    return this.files.find(file, this.caller.uid, syscall, follow)
  }

  private must(file: string, syscall: string, follow = true): FileNode {
    const { node } = this.find(file, syscall, follow)
    if (node === null) throw file_error('ENOENT', syscall, file)
    return node
  }

  private writable(folder: FileNode, syscall: string, file: string): void {
    if (folder.nlink === 0) throw file_error('ENOENT', syscall, file)
    if (!allowed(folder, this.caller.uid, 2)) throw file_error('EACCES', syscall, file)
  }

  open(given: Name, flags_given: unknown = 'r', mode_given?: unknown): number {
    const file = this.name(given)
    if (file === '/dev/tty') return this.terminal_open()
    const flags = typeof flags_given === 'number' ? flags_given
      : flags_named[String(flags_given ?? 'r')]
    assert(flags !== undefined, 'a file is opened in a known way')
    const how = flags & 3
    const writes = how !== 0
    const follow = (flags & constants.O_NOFOLLOW) === 0 && (flags & constants.O_EXCL) === 0
    const found = this.find(file, 'open', follow)
    const astray = this.files.followed
    let { node } = found
    if (node === null) {
      if (!(flags & constants.O_CREAT) || file.endsWith('/')) {
        throw file_error('ENOENT', 'open', file)
      }
      this.writable(found.folder, 'open', file)
      const mode = mode_of(mode_given, 0o666) & ~this.caller.umask
      node = this.change('create', file, true, () => {
        const made = this.files.node_new('file', mode & 0o7777, this.caller.uid)
        made.made_by = this.owner
        this.files.entry_set(found.folder, found.name, made)
        return made
      })
    } else {
      if (flags & constants.O_CREAT && flags & constants.O_EXCL) {
        throw file_error('EEXIST', 'open', file)
      }
      if (node.kind === 'link') throw file_error('ELOOP', 'open', file)
      if (node.kind === 'folder' && writes) throw file_error('EISDIR', 'open', file)
      if (flags & constants.O_DIRECTORY && node.kind !== 'folder') {
        throw file_error('ENOTDIR', 'open', file)
      }
      const needs = how === 0 ? 4 : how === 1 ? 2 : 6
      if (!allowed(node, this.caller.uid, needs)) throw file_error('EACCES', 'open', file)
      if (node.socket) throw file_error('EOPNOTSUPP', 'open', file)
      if (node.pipe) this.pipe_opened(file, how, flags)
      if (flags & constants.O_TRUNC && node.size > 0) {
        const emptied = node
        this.change('truncate', file, false, () => {
          emptied.bytes_set(new Uint8Array(0))
          this.files.contents_changed(emptied, found.folder, found.name)
        })
      }
    }
    assert(this.opened.size < opens_max, 'a program closes the files it opens')
    const fd = this.descriptor_next()
    this.opened.set(fd, {
      node, folder: found.folder, name: found.name, file, at: 0, reads: how !== 1, writes,
      appends: (flags & constants.O_APPEND) !== 0, astray,
    })
    this.looked('open', found)
    return fd
  }

  private descriptor_next(): number {
    const free = (fd: number) => !this.opened.has(fd) && !this.terminals.has(fd)
    for (let fd = 3; fd <= this.descriptors; fd += 1) if (free(fd)) return fd
    return ++this.descriptors
  }

  // The person's own terminal, which a program may open whatever its input is.
  private terminal_open(): number {
    if (this.caller.typed === undefined) throw file_error('ENXIO', 'open', '/dev/tty')
    const fd = this.descriptor_next()
    this.terminals.add(fd)
    return fd
  }

  // One line at a time, as a terminal gives them. Nothing once the person types no more.
  private terminal_read(into: Uint8Array): number {
    const { typed } = this.caller
    const line = Buffer.from(typed?.[0] ?? '')
    into.set(line.subarray(0, into.length))
    if (line.length > into.length) typed![0] = line.subarray(into.length).toString()
    else typed!.shift()
    return Math.min(line.length, into.length)
  }

  // How many files the program holds open: one it never closes is a leak.
  opened_count(): number {
    return this.opened.size
  }

  // A file held open, to be handed to a program this one starts.
  opened_of(fd: number): Open {
    return this.held(fd, 'dup')
  }

  private held(fd: unknown, syscall: string): Open {
    this.caller.check()
    const open = this.opened.get(fd as number)
    if (open === undefined) throw file_error('EBADF', syscall)
    return open
  }

  close(fd: number): void {
    if (this.terminals.delete(fd)) return
    this.held(fd, 'close')
    this.opened.delete(fd)
  }

  private read_fd(fd: number, into: Uint8Array, position: number | null): number {
    if (fd === 0 && this.caller.input_read !== undefined) return this.caller.input_read(into)
    if (this.terminals.has(fd)) return this.terminal_read(into)
    const open = this.held(fd, 'read')
    if (!open.reads) throw file_error('EBADF', 'read')
    if (open.node.kind === 'folder') throw file_error('EISDIR', 'read')
    if (open.node.pipe && position !== null) throw file_error('ESPIPE', 'read')
    this.led('read', open.file, open.astray)
    const from = position ?? open.at
    const bytes = open.node.bytes().subarray(from, from + into.length)
    into.set(bytes)
    if (position === null) open.at = from + bytes.length
    return bytes.length
  }

  private write_fd(fd: number, bytes: Uint8Array, position: number | null): number {
    if (fd === 1 || fd === 2 || this.terminals.has(fd)) {
      this.caller.check()
      this.caller.output(fd === 2 ? 2 : 1, bytes.slice())
      return bytes.length
    }
    const open = this.held(fd, 'write')
    if (!open.writes) throw file_error('EBADF', 'write')
    // As macOS has it, a place given is written at even in a file opened to be added to.
    const from = position ?? (open.appends ? open.node.size : open.at)
    this.files.followed = null
    this.led('write', open.file, open.astray)
    this.change('write', open.file, true, () => {
      open.node.bytes_write(from, bytes)
      this.files.contents_changed(open.node, open.folder, open.name)
    })
    if (position === null) open.at = from + bytes.length
    return bytes.length
  }

  read_file(given: Name | number, options?: Options) {
    const { encoding, flag } = options_of(options)
    if (typeof given === 'number') {
      const open = this.held(given, 'read')
      if (!open.reads) throw file_error('EBADF', 'read')
      if (open.node.kind === 'folder') throw file_error('EISDIR', 'read')
      this.led('read', open.file, open.astray)
      const bytes = open.node.bytes().subarray(open.at)
      open.at += bytes.length
      return read_as(bytes, encoding)
    }
    const fd = this.open(given, flag ?? 'r')
    try {
      const { node, file, astray } = this.held(fd, 'read')
      if (node.kind === 'folder') throw file_error('EISDIR', 'read')
      this.led('read', file, astray)
      return read_as(node.bytes(), encoding)
    } finally {
      this.opened.delete(fd)
    }
  }

  write_file(given: Name | number, data: unknown, options?: Options, append = false): void {
    const { encoding, flag, mode, flush } = options_of(options)
    const bytes = bytes_of(data, encoding).slice()
    if (typeof given === 'number') return void this.write_fd(given, bytes, null)

    const fd = this.open(given, flag ?? (append ? 'a' : 'w'), mode)
    try {
      if (bytes.length > 0) this.write_fd(fd, bytes, null)
      if (flush === true) this.fsync(fd)
    } finally {
      this.opened.delete(fd)
    }
  }

  stat(given: Name, follow: boolean, options?: Options): Stats | undefined {
    const file = this.name(given)
    const syscall = follow ? 'stat' : 'lstat'
    const quiet = options_of(options).throwIfNoEntry === false
    try {
      const found = quiet ? this.files.find_quietly(file, this.caller.uid, syscall, follow)
        : this.find(file, syscall, follow)
      if (quiet && !found?.node) return undefined
      if (!found?.node) throw file_error('ENOENT', syscall, file)
      const stats = new Stats(found.node)
      this.looked(syscall, found)
      return stats
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (quiet && code === 'ENOENT') return undefined
      throw error
    }
  }

  private mkdir(given: Name, options?: Options | number): string | undefined {
    const file = path.normalize(this.name(given)).replace(/(.)\/$/, '$1')
    const { recursive, mode } = typeof options === 'number' ? { recursive: false, mode: options }
      : options_of(options)
    const wanted = mode_of(mode, 0o777) & ~this.caller.umask
    const make = (at: string) => {
      const { folder, name, node } = this.find(at, 'mkdir', false)
      if (node !== null) {
        if (recursive === true && this.find(at, 'mkdir').node?.kind === 'folder') return undefined
        throw file_error(recursive === true ? 'ENOENT' : 'EEXIST', 'mkdir', at)
      }
      this.writable(folder, 'mkdir', at)
      this.change('mkdir', at, true, () => {
        const made = this.files.node_new('folder', wanted & 0o7777, this.caller.uid)
        this.files.entry_set(folder, name, made)
      })
      return at
    }
    if (recursive !== true) return void make(file)

    let first: string | undefined
    const missing: string[] = []
    for (let at = file; ; at = path.dirname(at)) {
      let node: FileNode | null
      try {
        node = this.find(at, 'mkdir').node
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        node = null
      }
      if (node !== null) {
        if (node.kind !== 'folder') {
          throw file_error(at === file ? 'EEXIST' : 'ENOTDIR', 'mkdir', file)
        }
        break
      }
      missing.unshift(at)
    }
    for (const at of missing) first ??= make(at)
    for (const at of missing.slice(1)) if (this.find(at, 'mkdir').node === null) make(at)
    return first
  }

  private readdir(given: Name, options?: Options): string[] | Entry[] {
    const file = this.name(given)
    const { withFileTypes, recursive } = options_of(options)
    assert(recursive !== true, 'not simulated: a folder read with all below it')
    const found = this.find(file, 'scandir')
    const { node } = found
    if (node === null) throw file_error('ENOENT', 'scandir', file)
    if (node.kind !== 'folder') throw file_error('ENOTDIR', 'scandir', file)
    if (!allowed(node, this.caller.uid, 4)) throw file_error('EACCES', 'scandir', file)
    // A real folder has no order that a program may count on.
    const names = [...node.entries!.keys()].sort()
    this.led('list', file)
    this.looked('readdir', found)
    if (withFileTypes !== true) return names
    return names.map((name) => new Entry(name, file, node.entries!.get(name)!))
  }

  private unlink(given: Name, syscall = 'unlink'): void {
    const file = this.name(given)
    const { folder, name, node } = this.find(file, syscall, false)
    if (node === null) throw file_error('ENOENT', syscall, file)
    if (node.kind === 'folder') throw file_error('EPERM', syscall, file)
    this.writable(folder, syscall, file)
    this.change('unlink', file, false, () => this.files.entry_remove(folder, name))
  }

  private rmdir(given: Name): void {
    const file = this.name(given)
    const { folder, name, node } = this.find(file, 'rmdir', false)
    if (node === null) throw file_error('ENOENT', 'rmdir', file)
    if (node.kind !== 'folder') throw file_error('ENOTDIR', 'rmdir', file)
    if (name === '' || name === '..') throw file_error('EINVAL', 'rmdir', file)
    if (node.entries!.size > 0) throw file_error('ENOTEMPTY', 'rmdir', file)
    this.writable(folder, 'rmdir', file)
    this.change('rmdir', file, false, () => this.files.entry_remove(folder, name))
  }

  private rm(given: Name, options?: Options): void {
    const file = this.name(given)
    const { recursive, force } = options_of(options)
    let node: FileNode | null
    try {
      node = this.find(file, 'rm', false).node
    } catch (error) {
      if (force === true && (error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (node === null) {
      if (force === true) return
      throw file_error('ENOENT', 'rm', file)
    }
    if (node.kind !== 'folder') return this.unlink(file, 'rm')
    if (recursive !== true) {
      throw Object.assign(file_error('EISDIR', 'rm', file), { code: 'ERR_FS_EISDIR' })
    }
    for (const name of [...node.entries!.keys()].sort()) this.rm(path.join(file, name), options)
    this.rmdir(file)
  }

  private rename(from_given: Name, to_given: Name): void {
    const [from, to] = [this.name(from_given), this.name(to_given)]
    const old = this.find(from, 'rename', false)
    if (old.node === null) throw file_error('ENOENT', 'rename', from, to)
    const next = this.find(to, 'rename', false)
    const { node } = old
    if ([old.name, next.name].some((name) => name === '' || name === '..')) {
      throw file_error('EINVAL', 'rename', from, to)
    }
    if (next.node === node) return
    // A folder is not moved into itself.
    if (node.kind === 'folder') {
      for (let at = next.folder; at !== this.files.root; at = at.parent!) {
        if (at === node) throw file_error('EINVAL', 'rename', from, to)
      }
    } else if (to.endsWith('/') && next.node === null) {
      throw file_error('ENOENT', 'rename', from, to)
    }
    if (next.node?.kind === 'folder') {
      if (node.kind !== 'folder') throw file_error('EISDIR', 'rename', from, to)
      if (next.node.entries!.size > 0) throw file_error('ENOTEMPTY', 'rename', from, to)
    } else if (next.node !== null && node.kind === 'folder') {
      throw file_error('ENOTDIR', 'rename', from, to)
    }
    this.writable(old.folder, 'rename', from)
    this.writable(next.folder, 'rename', to)
    this.change('rename', to, false, () => {
      node.nlink += 1
      this.files.together(() => {
        this.files.entry_set(next.folder, next.name, node)
        this.files.entry_remove(old.folder, old.name)
      })
      if (node.kind === 'folder') {
        node.parent = next.folder
        node.name = next.name
      }
    })
  }

  private link(from_given: Name, to_given: Name): void {
    const [from, to] = [this.name(from_given), this.name(to_given)]
    // As macOS has it, a link to a link is a link to what that one leads to.
    const node = this.must(from, 'link')
    const next = this.find(to, 'link', false)
    if (node.kind === 'folder') throw file_error('EPERM', 'link', from, to)
    if (next.node === null && to.endsWith('/')) throw file_error('ENOENT', 'link', from, to)
    if (next.node !== null) throw file_error('EEXIST', 'link', from, to)
    this.writable(next.folder, 'link', to)
    this.change('link', to, true, () => {
      node.nlink += 1
      this.files.entry_set(next.folder, next.name, node)
    })
  }

  private symlink(target: Name, given: Name): void {
    const file = this.name(given)
    const { folder, name, node } = this.find(file, 'symlink', false)
    if (node !== null) throw file_error('EEXIST', 'symlink', String(target), file)
    if (file.endsWith('/')) throw file_error('ENOENT', 'symlink', String(target), file)
    this.writable(folder, 'symlink', file)
    this.change('symlink', file, true, () => {
      const made = this.files.node_new('link', 0o755, this.caller.uid)
      made.target = String(target)
      this.files.entry_set(folder, name, made)
    })
  }

  private chmod(given: Name, mode: unknown): void {
    const file = this.name(given)
    const node = this.must(file, 'chmod')
    if (node.uid !== this.caller.uid) throw file_error('EPERM', 'chmod', file)
    this.change('chmod', file, false, () => {
      node.mode = mode_of(mode, 0) & 0o7777
    })
  }

  private times(node: FileNode, file: string, atime: unknown, mtime: unknown): void {
    const ms = (time: unknown) => time instanceof Date ? time.getTime() : Number(time) * 1000
    this.change('utimes', file, false, () => {
      node.atime_ms = ms(atime)
      node.mtime_ms = ms(mtime)
    })
  }

  private realpath(given: Name): string {
    const file = this.name(given)
    const { folder, name, node } = this.find(file, 'realpath')
    if (node === null) throw file_error('ENOENT', 'realpath', file)
    const real = path.join(this.files.path_of(folder), name)
    this.looked('realpath', { folder, name })
    if (node.kind === 'folder') return this.files.path_of(node)
    return real
  }

  private access(given: Name, mode: number = constants.F_OK): void {
    const file = this.name(given)
    const node = this.must(file, 'access')
    if (!allowed(node, this.caller.uid, mode)) throw file_error('EACCES', 'access', file)
  }

  private mkdtemp(prefix: Name): string {
    assert(++this.temporaries < 100_000, 'temporary folders are bounded')
    const file = this.name(prefix) + this.random_name()
    this.mkdir(file, { mode: 0o700 })
    return file
  }

  private copy_file(from: Name, to: Name, mode = 0): void {
    if (this.stat(from, true)!.isDirectory()) {
      throw Object.assign(file_error('EPERM', 'copyfile', String(from)), { code: 'ENOTSUP' })
    }
    const bytes = this.read_file(from) as Buffer
    this.write_file(to, bytes, { flag: mode & constants.COPYFILE_EXCL ? 'wx' : 'w' })
  }

  private exists(given: Name): boolean {
    try {
      return this.find(this.name(given), 'access').node !== null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === undefined) throw error
      return false
    }
  }

  private watch(given: Name, ...rest: unknown[]) {
    const file = this.name(given)
    const node = this.must(file, 'watch')
    const heard = rest.find((one) => typeof one === 'function') as
      | ((kind: string, name: string) => void) | undefined
    const listeners = new Map<string, ((...args: unknown[]) => void)[]>()
    let open = true
    const stop = this.files.watch(node, (name) => {
      // The system tells of a change a little later, and of several at once only once.
      this.clock.after(10, this.owner, () => {
        if (!open) return
        heard?.('change', name)
        for (const listener of listeners.get('change') ?? []) listener('change', name)
      })
    })
    const watcher = {
      close: () => {
        open = false
        stop()
      },
      on: (kind: string, listener: (...args: unknown[]) => void) => {
        listeners.set(kind, [...(listeners.get(kind) ?? []), listener])
        return watcher
      },
      ref: () => watcher,
      unref: () => watcher,
    }
    return watcher
  }

  private opendir(given: Name) {
    const entries = this.readdir(given, { withFileTypes: true }) as Entry[]
    let at = 0
    let open = true
    const read = () => {
      assert(open, 'a closed folder is not read')
      return entries[at++] ?? null
    }
    return {
      path: this.name(given), readSync: read, read: async () => read(),
      closeSync: () => void (open = false), close: async () => void (open = false),
    }
  }

  // A file opened by the calls that answer later.
  private handle(fd: number) {
    const written = (bytes: number, buffer: unknown) => ({ bytesWritten: bytes, buffer })
    return {
      fd,
      write: (data: unknown, offset?: unknown, length?: number, position?: number | null) => {
        const whole = bytes_of(data)
        const from = typeof offset === 'number' ? offset : 0
        const part = whole.slice(from, length === undefined ? whole.length : from + length)
        return this.later(() => written(this.write_fd(fd, part, position ?? null), data))
      },
      writeFile: (data: unknown, options?: Options) =>
        this.later(() => this.write_file(fd, data, options)),
      appendFile: (data: unknown, options?: Options) =>
        this.later(() => this.write_file(fd, data, options)),
      readFile: (options?: Options) => this.later(() => this.read_file(fd, options)),
      read: (into: Uint8Array, offset = 0, length?: number, position?: number | null) => {
        const part = into.subarray(offset, length === undefined ? into.length : offset + length)
        return this.later(() =>
          ({ bytesRead: this.read_fd(fd, part, position ?? null), buffer: into }))
      },
      stat: () => this.later(() => new Stats(this.held(fd, 'fstat').node)),
      sync: () => this.later(() => this.fsync(fd)),
      datasync: () => this.later(() => this.fsync(fd)),
      truncate: (size = 0) => this.later(() => this.held(fd, 'ftruncate').node.truncate(size)),
      utimes: (atime: unknown, mtime: unknown) => this.later(() => {
        const open = this.held(fd, 'futimes')
        this.times(open.node, open.file, atime, mtime)
      }),
      close: () => this.later(() => this.close(fd)),
    }
  }

  private fsync(fd: number): void {
    const { node, file } = this.held(fd, 'fsync')
    this.change('fsync', file, false, () => this.files.synced(node))
  }

  private stream_write(given: Name, options?: Options) {
    const { fd: chosen } = options_of(options)
    const fd = typeof chosen === 'number' ? chosen : this.open(given, 'w')
    return new Writable({
      write: (chunk, encoding, done) => {
        try {
          this.write_fd(fd, bytes_of(chunk, encoding).slice(), null)
          done()
        } catch (error) {
          done(error as Error)
        }
      },
    })
  }

  // The calls that go by a file's name.
  private named_calls(): Calls {
    return {
      accessSync: (file: Name, mode?: number) => this.access(file, mode),
      appendFileSync: (file: Name | number, data: unknown, options?: Options) =>
        this.write_file(file, data, options, true),
      chmodSync: (file: Name, mode: unknown) => this.chmod(file, mode),
      copyFileSync: (from: Name, to: Name, mode?: number) => this.copy_file(from, to, mode),
      existsSync: (file: Name) => this.exists(file),
      linkSync: (from: Name, to: Name) => this.link(from, to),
      lstatSync: (file: Name, options?: Options) => this.stat(file, false, options),
      mkdirSync: (file: Name, options?: Options | number) => this.mkdir(file, options),
      mkdtempSync: (prefix: Name) => this.mkdtemp(prefix),
      opendirSync: (file: Name) => this.opendir(file),
      readFileSync: (file: Name | number, options?: Options) => this.read_file(file, options),
      readdirSync: (file: Name, options?: Options) => this.readdir(file, options),
      readlinkSync: (given: Name) => {
        const file = this.name(given)
        const node = this.must(file, 'readlink', false)
        if (node.kind !== 'link') throw file_error('EINVAL', 'readlink', file)
        return node.target
      },
      realpathSync: Object.assign((file: Name) => this.realpath(file), {
        native: (file: Name) => this.realpath(file),
      }),
      renameSync: (from: Name, to: Name) => this.rename(from, to),
      rmSync: (file: Name, options?: Options) => this.rm(file, options),
      rmdirSync: (file: Name) => this.rmdir(file),
      statSync: (file: Name, options?: Options) => this.stat(file, true, options),
      symlinkSync: (target: Name, file: Name) => this.symlink(target, file),
      truncateSync: (given: Name, size = 0) => {
        const file = this.name(given)
        const node = this.must(file, 'truncate')
        if (node.kind === 'folder') throw file_error('EISDIR', 'truncate', file)
        this.change('truncate', file, false, () => node.truncate(size))
      },
      unlinkSync: (file: Name) => this.unlink(file),
      utimesSync: (given: Name, atime: unknown, mtime: unknown) => {
        const file = this.name(given)
        this.times(this.must(file, 'utime'), file, atime, mtime)
      },
      writeFileSync: (file: Name | number, data: unknown, options?: Options) =>
        this.write_file(file, data, options),
    }
  }

  // The calls that go by the number of an open file.
  private open_calls(): Calls {
    return {
      closeSync: (fd: number) => this.close(fd),
      fstatSync: (fd: number) => fd === 0 && this.caller.input_kind !== undefined
        ? new InputStats(this.caller.input_kind) : new Stats(this.held(fd, 'fstat').node),
      fsyncSync: (fd: number) => this.fsync(fd),
      ftruncateSync: (fd: number, size = 0) => {
        const open = this.held(fd, 'ftruncate')
        if (!open.writes) throw file_error('EINVAL', 'ftruncate')
        this.change('truncate', open.file, false, () => open.node.truncate(size))
      },
      futimesSync: (fd: number, atime: unknown, mtime: unknown) => {
        const open = this.held(fd, 'futimes')
        this.times(open.node, open.file, atime, mtime)
      },
      openSync: (file: Name, flags?: unknown, mode?: unknown) => this.open(file, flags, mode),
      readSync: (fd: number, into: Uint8Array, ...rest: unknown[]) => {
        const named = rest[0] !== null && typeof rest[0] === 'object'
          ? rest[0] as { offset?: number; length?: number; position?: number | null } : null
        const offset = named ? named.offset ?? 0 : (rest[0] as number | undefined) ?? 0
        const length = named ? named.length : rest[1] as number | undefined
        const position = named ? named.position : rest[2] as number | null | undefined
        const view = new Uint8Array(into.buffer, into.byteOffset, into.byteLength)
        const part = view.subarray(offset, length === undefined ? view.length : offset + length)
        return this.read_fd(fd, part, position ?? null)
      },
      writeSync: (fd: number, data: unknown, ...rest: unknown[]) => {
        const whole = bytes_of(data, typeof data === 'string' ? rest[1] : undefined)
        if (typeof data === 'string') {
          return this.write_fd(fd, whole, (rest[0] as number | undefined) ?? null)
        }
        const [offset = 0, length = whole.length - (offset as number), position = null] =
          rest as [number?, number?, (number | null)?]
        return this.write_fd(fd, whole.slice(offset!, offset! + length!), position ?? null)
      },
    }
  }

  // The same calls, as promises.
  private promised_calls(sync: Calls): Record<string, unknown> {
    const later = (call: (...args: never[]) => unknown) =>
      (...args: unknown[]) => this.later(() => call(...(args as never[])))
    const promises: Record<string, unknown> = { constants }
    for (const [name, call] of Object.entries(sync)) {
      promises[name.replace(/Sync$/, '')] = later(call as (...args: never[]) => unknown)
    }
    promises.open = (file: Name, flags?: unknown, mode?: unknown) =>
      this.later(() => this.handle(this.open(file, flags, mode)))
    promises.opendir = (file: Name) => this.later(() => this.opendir(file))
    return promises
  }

  // The same calls, that answer to a function given last.
  private answered_calls(promises: Record<string, unknown>): Record<string, unknown> {
    const answered: Record<string, unknown> = {}
    for (const [name, call] of Object.entries(promises)) {
      if (typeof call !== 'function') continue
      answered[name] = (...args: unknown[]) => {
        const done = args.pop() as (error: unknown, value?: unknown) => void
        assert(typeof done === 'function', 'a call that answers later says to whom')
        void (call as (...given: unknown[]) => Promise<unknown>)(...args)
          .then((value) => done(null, value), (error) => done(error))
      }
    }
    return answered
  }

  private api_make(): Record<string, unknown> {
    const sync = { ...this.named_calls(), ...this.open_calls() }
    const promises = this.promised_calls(sync)
    const api: Record<string, unknown> = {
      ...this.answered_calls(promises), ...sync, constants, promises, Stats, Dirent: Entry,
      watch: (file: Name, ...rest: unknown[]) => this.watch(file, ...rest),
      openAsBlob: async (file: Name) => new Blob([this.read_file(file) as Buffer<ArrayBuffer>]),
      createWriteStream: (file: Name, options?: Options) => this.stream_write(file, options),
    }
    api.default = api
    return api
  }
}
