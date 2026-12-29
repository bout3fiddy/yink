import path from 'node:path'
import { assert } from '../../shared/assert'
import type { SharedDatabase } from './database'

export const device_number = 16777234
const links_followed_max = 40
const names_max = 255
export const written_ms_max = 60_000
export const written = (now_ms: number, at_ms: number): boolean =>
  Math.abs(now_ms - at_ms) > written_ms_max

const messages = {
  EACCES: ['permission denied', 13],
  EBADF: ['bad file descriptor', 9],
  EBUSY: ['resource busy or locked', 16],
  EEXIST: ['file already exists', 17],
  EINVAL: ['invalid argument', 22],
  EIO: ['i/o error', 5],
  EISDIR: ['illegal operation on a directory', 21],
  ELOOP: ['too many symbolic links encountered', 62],
  EMLINK: ['too many links', 31],
  ENAMETOOLONG: ['name too long', 63],
  ENOENT: ['no such file or directory', 2],
  ENOSPC: ['no space left on device', 28],
  ENOTDIR: ['not a directory', 20],
  ENOTEMPTY: ['directory not empty', 66],
  ENXIO: ['no such device or address', 6],
  EOPNOTSUPP: ['operation not supported on socket', 102],
  ESPIPE: ['invalid seek', 29],
  EPERM: ['operation not permitted', 1],
} as const
export type FileErrorCode = keyof typeof messages

export function file_error(code: FileErrorCode, syscall: string, at?: string, to?: string): Error {
  const [message, number] = messages[code]
  const where = at === undefined ? '' : ` '${at}'${to === undefined ? '' : ` -> '${to}'`}`
  return Object.assign(new Error(`${code}: ${message}, ${syscall}${where}`), {
    code, errno: -number, syscall, ...(at !== undefined && { path: at }),
    ...(to !== undefined && { dest: to }),
  })
}

const absent = new Error('nothing is there')

const pieces_known = new Map<string, readonly string[]>()
const pieces_most = 20_000
function pieces_of(file: string): readonly string[] {
  let known = pieces_known.get(file)
  if (known !== undefined) return known
  if (pieces_known.size > pieces_most) pieces_known.clear()
  known = file.split('/').filter((piece) => piece !== '' && piece !== '.')
  pieces_known.set(file, known)
  return known
}

export type Kind = 'file' | 'folder' | 'link'

export class FileNode {
  nlink = 1
  atime_ms: number
  mtime_ms: number
  ctime_ms: number
  readonly entries: Map<string, FileNode> | null
  parent: FileNode | null = null
  name = ''
  target = ''
  socket = false
  made_by: object | null = null
  pipe = false
  astray = false
  database: SharedDatabase | null = null
  private buffer: Uint8Array = new Uint8Array(0)
  private used = 0
  private before: Uint8Array | null = null

  constructor(
    readonly kind: Kind,
    readonly ino: number,
    public mode: number,
    public uid: number,
    now_ms: number,
  ) {
    this.entries = kind === 'folder' ? new Map() : null
    this.atime_ms = this.mtime_ms = this.ctime_ms = this.birth_ms = now_ms
    if (kind === 'file') this.before = new Uint8Array(0)
  }

  readonly birth_ms: number

  get size(): number {
    if (this.kind === 'folder') return 64 + this.entries!.size * 32
    if (this.kind === 'link') return Buffer.byteLength(this.target)
    return this.database === null ? this.used : this.database.size()
  }

  bytes(): Uint8Array {
    assert(this.kind === 'file', 'only a file has contents')
    return this.database === null ? this.buffer.subarray(0, this.used) : this.database.bytes()
  }

  private changing(): void {
    if (this.database !== null) this.database.detach()
    this.before ??= this.buffer.slice(0, this.used)
  }

  bytes_set(bytes: Uint8Array): void {
    this.changing()
    this.buffer = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)
    this.used = bytes.length
  }

  bytes_write(at: number, chunk: Uint8Array): void {
    assert(Number.isInteger(at) && at >= 0, 'a write has a place')
    this.changing()
    const end = at + chunk.length
    if (end > this.buffer.length) {
      const grown = new Uint8Array(Math.max(end, this.buffer.length * 2, 256))
      grown.set(this.buffer.subarray(0, this.used))
      this.buffer = grown
    }
    if (at > this.used) this.buffer.fill(0, this.used, at)
    this.buffer.set(chunk, at)
    this.used = Math.max(this.used, end)
  }

  truncate(size: number): void {
    this.changing()
    if (size < this.used) this.used = size
    else this.bytes_write(size, new Uint8Array(0))
  }

  synced(): void {
    this.before = null
  }

  power_lost(keep_all: boolean): void {
    if (this.before === null || this.database !== null) return
    if (!keep_all) {
      this.buffer = this.before
      this.used = this.before.length
    }
    this.before = null
  }
}

export type Found = { folder: FileNode; name: string; node: FileNode | null; held: boolean }

export class Files {
  readonly root: FileNode
  private inos = 1000
  private readonly by_ino = new Map<number, FileNode>()
  private unsynced: { at_ms: number; undo: () => void }[] = []
  private readonly watchers = new Set<{ folder: FileNode; heard: (name: string) => void }>()
  on_name: ((folder: FileNode, name: string, there: boolean) => void) | null = null
  on_look: ((what: string, folder: FileNode, name: string, by: object) => void) | null = null
  on_astray: ((what: string, file: string, at: string, by: object) => void) | null = null
  followed: true | string | null = null
  private readonly second_names = new Map<string, string>()

  constructor(readonly date_ms: () => number, readonly uid = 501) {
    this.root = this.node_new('folder', 0o755, 0)
    this.root.parent = this.root
  }

  node_new(kind: Kind, mode: number, uid: number): FileNode {
    const node = new FileNode(kind, ++this.inos, mode, uid, this.date_ms())
    if (kind === 'folder') this.by_ino.set(node.ino, node)
    return node
  }

  find(file: string, uid: number, syscall: string, follow = true, links = 0): Found {
    assert(path.isAbsolute(file), 'a path is resolved from the root')
    if (file.includes('\0')) throw file_error('EINVAL', syscall, file)
    if (links > links_followed_max) throw file_error('ELOOP', syscall, file)

    let folder = this.root
    const pieces = pieces_of(file)
    const held = file.endsWith('/') && file !== '/'
    let first = 0
    if (pieces[0] === '.vol' && pieces.length >= 3) {
      const node = this.by_ino.get(Number(pieces[2]))
      const gone = Number(pieces[1]) !== device_number || node === undefined || node.nlink === 0
      if (gone) throw file_error('ENOENT', syscall, file)
      if (pieces.length === 3) return { folder: node.parent ?? node, name: node.name, node, held }
      folder = node
      first = 3
    }
    if (pieces.length === 0) return { folder, name: '', node: folder, held }

    for (let at = first; ; at += 1) {
      const name = pieces[at]!
      const last = at === pieces.length - 1
      if (folder.kind !== 'folder') throw file_error('ENOTDIR', syscall, file)
      if (!allowed(folder, uid, 1)) throw file_error('EACCES', syscall, file)
      const long = name.length > names_max / 3 && Buffer.byteLength(name) > names_max
      if (long) throw file_error('ENAMETOOLONG', syscall, file)
      const node = name === '..' ? folder.parent! : folder.entries!.get(name) ?? null
      if (node?.kind === 'link' && (!last || follow || held)) {
        if (node.astray) this.followed = true
        const base = path.isAbsolute(node.target) ? '' : this.path_of(folder)
        const rest = pieces.slice(at + 1).join('/')
        const next = path.join(base || '/', node.target, rest) + (held ? '/' : '')
        return this.find(next, uid, syscall, follow, links + 1)
      }
      if (last) {
        if (this.second_names.size > 0) {
          this.followed ??= this.second_names.get(`${folder.ino}/${name}`) ?? null
        }
        if (held && node !== null && node.kind !== 'folder') {
          throw file_error('ENOTDIR', syscall, file)
        }
        return { folder, name, node, held }
      }
      if (node === null) throw this.quiet ? absent : file_error('ENOENT', syscall, file)
      folder = node
    }
  }

  private quiet = false
  find_quietly(file: string, uid: number, syscall: string, follow: boolean): Found | null {
    this.quiet = true
    try {
      return this.find(file, uid, syscall, follow)
    } catch (error) {
      if (error === absent) return null
      throw error
    } finally {
      this.quiet = false
    }
  }

  reached_by_others(file: string): boolean {
    let at = this.root
    for (const name of file.split('/').slice(1, -1)) {
      const next = at.entries?.get(name)
      if (next?.kind !== 'folder' || (next.mode & 0o011) === 0) return false
      at = next
    }
    return true
  }

  real(file: string): string {
    const { folder, name, node } = this.find(file, 0, 'realpath')
    if (node?.kind === 'folder') return this.path_of(node)
    return path.join(this.path_of(folder), name)
  }

  path_of(folder: FileNode): string {
    const names: string[] = []
    for (let at = folder; at !== this.root; at = at.parent!) {
      assert(names.length < 1000, 'folders do not hold each other')
      names.unshift(at.name)
    }
    return `/${names.join('/')}`
  }

  entry_set(folder: FileNode, name: string, node: FileNode): void {
    assert(folder.entries !== null && name.length > 0, 'a name is put in a folder')
    this.on_name?.(folder, name, true)
    this.second_names.delete(`${folder.ino}/${name}`)
    const old = folder.entries.get(name)
    const place = { parent: node.parent, name: node.name }
    folder.entries.set(name, node)
    if (old !== undefined) old.nlink -= 1
    if (node.kind === 'folder') {
      node.parent = folder
      node.name = name
    }
    this.touched(folder)
    this.unsynced.push({ at_ms: this.date_ms(), undo: () => {
      if (old === undefined) folder.entries!.delete(name)
      else {
        folder.entries!.set(name, old)
        old.nlink += 1
      }
      if (node.kind === 'folder') Object.assign(node, place)
    } })
    this.told(folder, name)
  }

  together(change: () => void): void {
    const from = this.unsynced.length
    change()
    const undos = this.unsynced.splice(from).reverse()
    this.unsynced.push({ at_ms: this.date_ms(), undo: () => undos.forEach(({ undo }) => undo()) })
  }

  entry_remove(folder: FileNode, name: string): void {
    const old = folder.entries!.get(name)
    assert(old !== undefined, 'only a name that is there is removed')
    this.on_name?.(folder, name, false)
    this.second_names.delete(`${folder.ino}/${name}`)
    folder.entries!.delete(name)
    old.nlink -= 1
    old.ctime_ms = this.date_ms()
    this.touched(folder)
    this.unsynced.push({ at_ms: this.date_ms(), undo: () => {
      folder.entries!.set(name, old)
      old.nlink += 1
    } })
    this.told(folder, name)
  }

  private touched(folder: FileNode): void {
    folder.mtime_ms = folder.ctime_ms = this.date_ms()
  }

  contents_changed(node: FileNode, folder: FileNode | null, name: string): void {
    node.mtime_ms = node.ctime_ms = this.date_ms()
    if (folder !== null) this.told(folder, name)
  }

  synced(node: FileNode): void {
    node.synced()
    this.unsynced = []
  }

  watch(folder: FileNode, heard: (name: string) => void): () => void {
    const watcher = { folder, heard }
    this.watchers.add(watcher)
    return () => void this.watchers.delete(watcher)
  }

  private told(folder: FileNode, name: string): void {
    for (const watcher of [...this.watchers]) if (watcher.folder === folder) watcher.heard(name)
  }

  power_cut(below: (bound: number) => number): void {
    const now_ms = this.date_ms()
    const old = ({ at_ms }: { at_ms: number }) => written(now_ms, at_ms)
    const sure = this.unsynced.reduce((count, one, at) => old(one) ? at + 1 : count, 0)
    const kept = sure + below(this.unsynced.length - sure + 1)
    while (this.unsynced.length > kept) this.unsynced.pop()!.undo()
    this.unsynced = []
    this.watchers.clear()
    for (const { node } of this.all()) {
      if (node.kind !== 'file') continue
      const keep_all = below(2) === 1
      const whole = keep_all || written(now_ms, node.ctime_ms)
      if (node.database === null) node.power_lost(whole)
      else node.database.power_lost(keep_all, now_ms)
    }
  }

  shut_down(): void {
    this.unsynced = []
    this.watchers.clear()
    for (const { node } of this.all()) {
      node.synced()
      node.database?.synced()
    }
  }

  *all(from = this.root, at = ''): Generator<{ file: string; node: FileNode }> {
    for (const name of [...from.entries!.keys()].sort()) {
      const node = from.entries!.get(name)!
      yield { file: `${at}/${name}`, node }
      if (node.kind === 'folder') yield* this.all(node, `${at}/${name}`)
    }
  }

  make_folder(folder: string, mode = 0o755, uid = this.uid): FileNode {
    let at = this.root
    for (const name of folder.split('/').filter(Boolean)) {
      let next = at.entries!.get(name)
      while (next?.kind === 'link') next = this.find(next.target, 0, 'setup').node!
      if (next === undefined) {
        next = this.node_new('folder', mode, uid)
        this.entry_set(at, name, next)
      }
      at = next
    }
    return at
  }

  make_file(file: string, contents: string | Uint8Array, mode = 0o644, uid = this.uid): FileNode {
    const folder = this.make_folder(path.dirname(file))
    const node = this.node_new('file', mode, uid)
    node.bytes_set(typeof contents === 'string' ? Buffer.from(contents) : contents)
    this.entry_set(folder, path.basename(file), node)
    this.synced(node)
    return node
  }

  make_link(file: string, target: string): void {
    const node = this.node_new('link', 0o755, this.uid)
    node.target = target
    this.entry_set(this.make_folder(path.dirname(file)), path.basename(file), node)
  }

  make_second_name(file: string, first: string): void {
    const { node } = this.find(first, 0, 'link')
    assert(node !== null && node.kind === 'file', 'a file is given a second name')
    const { folder, name } = this.find(file, 0, 'link', false)
    node.nlink += 1
    this.entry_set(folder, name, node)
    this.second_names.set(`${folder.ino}/${name}`, first)
  }

  read(file: string): Uint8Array | null {
    try {
      const { node } = this.find(file, 0, 'read')
      return node?.kind === 'file' ? node.bytes() : null
    } catch {
      return null
    }
  }

  text(file: string): string | null {
    const bytes = this.read(file)
    return bytes === null ? null : Buffer.from(bytes).toString('utf8')
  }
}

export function allowed(node: FileNode, uid: number, bits: number): boolean {
  if (uid === 0) return bits !== 1 || node.kind === 'folder' || (node.mode & 0o111) !== 0
  const granted = node.uid === uid ? node.mode >> 6 : node.mode
  return (granted & bits) === bits
}
