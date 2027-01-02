import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { private_folder_ensure } from '../runtime/feed_fs'
import { assert, AssertionError } from '../shared/assert'
import type { Sqlite } from '../runtime/sqlite'
import {
  journal_file_present, journal_open, journal_read, journal_save, journal_sqlite,
  JournalDamage, type JournalState,
} from './approval_journal'
import {
  board_file_header, board_file_held, board_file_holds, board_file_name, board_file_open,
  type BoardFile, type OldFiles,
} from './board_file'
import {
  blob_board_open, blob_board_remove, blob_directory, blob_index_file, blob_link_prefix,
} from './blob_store'
import { wyhash } from '../runtime/runtime'
import { board_default_id, board_id_pattern } from '../shared/board_session'
import { follow_file_bytes_max } from '../shared/follow_state'
import { picture_hash_pattern } from '../shared/board_picture'
import { video_hash_pattern, video_head_bytes } from '../shared/chat_video'
import { folder_held } from '../cli/context_files'
import { asks_kept_max } from '../shared/board_asks'

export type Disk = {
  board_active(active: boolean): BoardFile | undefined
  board_directory?(): string
  transaction<T>(work: () => T): T
  journal_write(state: JournalState, bytes: Uint8Array, approval?: boolean): void
  read(name: FileName): Uint8Array | null
  write_atomic(name: FileName, bytes: Uint8Array, approval?: boolean): void
  picture_hashes(): string[]
  picture_read(hash: string): Uint8Array | null
  picture_write(hash: string, bytes: Uint8Array, modified_ms?: number): void
  picture_modified_ms?(hash: string): number
  picture_remove(hash: string): void
  video_files(): VideoFile[]
  video_info(hash: string): (VideoFile & { head: Uint8Array }) | null
  video_blob(hash: string): Promise<Blob | null>
  video_upload(now_ms: number): Promise<VideoUpload>
  video_remove(name: string): void
}

export type PictureAge = { readonly modified_ms: number; readonly started: number }

const picture_ages_by_directory = new Map<string, Map<string, PictureAge>>()
const picture_ages_by_disk = new WeakMap<Disk, Map<string, PictureAge>>()

export function picture_ages_of(disk: Disk): Map<string, PictureAge> {
  const directory = disk.board_directory?.()
  assert(directory === undefined || directory.length > 0, 'a board directory is named')
  const held = directory === undefined
    ? picture_ages_by_disk.get(disk)
    : picture_ages_by_directory.get(directory)

  if (held !== undefined) return held

  const ages = new Map<string, PictureAge>()

  if (directory === undefined) picture_ages_by_disk.set(disk, ages)
  else picture_ages_by_directory.set(directory, ages)

  assert(directory === undefined || picture_ages_by_directory.get(directory) === ages, 'one map')
  return ages
}

export function picture_ages_forget(directory: string): void {
  assert(directory.length > 0, 'a forgotten board directory is named')
  picture_ages_by_directory.delete(directory)
  assert(!picture_ages_by_directory.has(directory), 'a forgotten board holds no picture ages')
}

export type VideoFile = { name: string; bytes: number; modified_ms: number }
export const video_part_pattern = /^[a-f0-9]{32}\.part$/
export const video_name_valid = (name: string) =>
  video_hash_pattern.test(name) || video_part_pattern.test(name)

export type VideoUpload = {
  write(chunk: Uint8Array): Promise<void>
  keep(
    hash: string, now_ms: number, signal?: AbortSignal, clock?: () => number,
  ): Promise<void>
  discard(): Promise<void>
}

type UploadBytes = { bytes: number }

const upload_bytes_by_directory = new Map<string, UploadBytes>()
const upload_bytes_by_object = new WeakMap<object, UploadBytes>()

function upload_bytes_bucket(key: string | object): UploadBytes {
  assert(key !== null, 'an upload tracker has a key')
  if (typeof key === 'string') {
    let bucket = upload_bytes_by_directory.get(key)
    if (bucket === undefined) {
      bucket = { bytes: 0 }
      upload_bytes_by_directory.set(key, bucket)
    }
    return bucket
  }
  let bucket = upload_bytes_by_object.get(key)
  if (bucket === undefined) {
    bucket = { bytes: 0 }
    upload_bytes_by_object.set(key, bucket)
  }
  return bucket
}

export function video_upload_bytes_active(key: string | object): number {
  const bucket = typeof key === 'string'
    ? upload_bytes_by_directory.get(key)
    : upload_bytes_by_object.get(key)
  assert(bucket === undefined || bucket.bytes >= 0, 'active upload bytes are never negative')
  return bucket?.bytes ?? 0
}

export function video_upload_tracker(key: string | object) {
  assert(typeof key === 'string' ? key.length > 0 : key !== null, 'an upload tracker has a key')
  const bucket = upload_bytes_bucket(key)
  let written = 0
  let closed = false
  return {
    wrote(bytes: number) {
      assert(Number.isSafeInteger(bytes) && bytes >= 0, 'uploaded bytes are whole')
      assert(!closed, 'a closed upload writes nothing')
      written += bytes
      bucket.bytes += bytes
      assert(bucket.bytes >= written, 'uploaded bytes include this upload')
    },
    close() {
      assert(!closed || written === 0, 'an upload closes once')
      if (closed) return
      closed = true
      bucket.bytes -= written
      assert(bucket.bytes >= 0, 'closed upload bytes leave once')
      written = 0
    },
  }
}

export const board_file_names = [
  'board.snapshot',
  'drawing.image',
  'drawing.frame',
  'pages.cache',
  'cleaned.state',
  'ideas.state',
  'events.state',
  'takes.state',
  'asks.state',
  'multiplayer.state',
  'interpretation.archive',
  'ideas.archive',
  'canvas.archive',
  'native.journal',
  'agent_canvas.archive',
] as const
export const file_names = [
  ...board_file_names,
  'sessions.registry',
  'wake.registry',
  'follow.state',
  'todos.state',
  'stream.state',
  'workflows.state',
  'starts.state',
  'native.generation',
  'whiteboard.key',
  'takeover.key',
  'browser.pairings',
  'devices.registry',
  'agents.state',
  'summaries.state',
] as const
export type FileName = (typeof file_names)[number]

export type EnvelopeKind =
  | 'board'
  | 'image'
  | 'previews'
  | 'frame'
  | 'cleaned'
  | 'registry'
  | 'events'
  | 'takes'
  | 'asks'
  | 'native'
  | 'multiplayer'
  | 'devices'
  | 'wake'
  | 'follow'
  | 'todos'
  | 'stream'
  | 'workflows'
  | 'agents'
  | 'summaries'
  | 'starts'

export class StorageError extends Error {}
export class BoardFileError extends StorageError {}
export type Envelope = { kind: EnvelopeKind; label: string; payload: Uint8Array }
export type Decoded = { ok: true; envelope: Envelope } | { ok: false; reason: string }

const magic = 'tldraw-sync'
const version = 1

const registry_size_bytes_max = 128 * 1024
export const header_size_bytes_max = 256
const payload_size_bytes_max = 1024 * 1024 * 1024

export const event_journal_bytes_max = 9 * 1024 * 1024

export const asks_kept_bytes_max = asks_kept_max * 2048 + 1024

export const summaries_bytes_max = 8 * 1024 * 1024

export const previews_bytes_max = 2 * 1024 * 1024

export const board_file_limits = {
  'events.state': event_journal_bytes_max,
  'takes.state': 32 * 1024 * 1024,
  'asks.state': asks_kept_bytes_max,
}

const file_size_limits: Partial<Record<FileName, number>> = {
  ...board_file_limits,
  'native.generation': 36,
  'browser.pairings': 8192,
  'devices.registry': 8192,
  'agents.state': 512 * 1024,
  'summaries.state': summaries_bytes_max,
  'sessions.registry': registry_size_bytes_max,
  'wake.registry': 8192,
  'follow.state': follow_file_bytes_max,
  'todos.state': 512 * 1024,
  'stream.state': 4 * 1024 * 1024,
  'workflows.state': 2 * 1024 * 1024,
  'starts.state': 512 * 1024,
  'native.journal': 24 * 1024 * 1024 + header_size_bytes_max,
  'pages.cache': previews_bytes_max + header_size_bytes_max,
  'board.snapshot': payload_size_bytes_max + header_size_bytes_max,
}
const newline = 0x0a
const label_pattern = /^[0-9a-f-]{1,64}$/

export function envelope_encode(envelope: Envelope): Uint8Array {
  assert(label_pattern.test(envelope.label), 'label is a short hex token')

  const size = envelope.payload.byteLength
  assert(size <= payload_size_bytes_max, 'payload is bounded')
  const checksum = checksum_hex(envelope.payload)
  const header = `${magic} ${version} ${envelope.kind} ${envelope.label} ${size} ${checksum}\n`
  const header_bytes = new TextEncoder().encode(header)
  assert(header_bytes.byteLength <= header_size_bytes_max, 'header fits its bound')

  const bytes = new Uint8Array(header_bytes.byteLength + size)
  bytes.set(header_bytes, 0)
  bytes.set(envelope.payload, header_bytes.byteLength)
  assert(bytes[header_bytes.byteLength - 1] === newline, 'header ends its line')
  return bytes
}

export function envelope_decode(bytes: Uint8Array, kind: EnvelopeKind): Decoded {
  const header_end = bytes.subarray(0, header_size_bytes_max).indexOf(newline)

  if (header_end < 0) return { ok: false, reason: 'header line is missing' }

  const header = new TextDecoder().decode(bytes.subarray(0, header_end))
  const fields = header.split(' ')

  if (fields.length !== 6) return { ok: false, reason: 'header has the wrong field count' }

  const [magic_found, version_found, kind_found, label, size_text, checksum] = fields as [
    string,
    string,
    string,
    string,
    string,
    string,
  ]

  if (magic_found !== magic) return { ok: false, reason: 'not a Yink file' }

  if (version_found !== String(version)) return { ok: false, reason: 'unknown file version' }

  if (kind_found !== kind) return { ok: false, reason: `expected a ${kind} file` }

  if (!label_pattern.test(label)) return { ok: false, reason: 'label is malformed' }

  if (!/^[0-9]{1,12}$/.test(size_text)) return { ok: false, reason: 'size is malformed' }

  const payload = bytes.subarray(header_end + 1)

  if (payload.byteLength !== Number(size_text)) {
    return { ok: false, reason: 'payload is truncated or padded' }
  }

  if (checksum_hex(payload) !== checksum) return { ok: false, reason: 'checksum mismatch' }

  assert(payload.byteLength <= bytes.byteLength, 'payload lies inside the file')
  assert(header_end < header_size_bytes_max, 'header fits its bound')
  return { ok: true, envelope: { kind, label, payload } }
}

function checksum_hex(payload: Uint8Array): string {
  const checksum = wyhash(payload).toString(16).padStart(16, '0')
  assert(checksum.length === 16, 'checksum is sixty-four bits of hex')
  return checksum
}

function board_location(directory: string): { blob_root: string; session: string } {
  assert(path.isAbsolute(directory), 'board directory is an absolute path')
  const normalized = path.resolve(directory)
  const base = path.basename(normalized)
  const parent = path.dirname(normalized)
  const named =
    path.basename(parent) === 'sessions' && board_id_pattern.test(base) && base !== board_default_id
  assert(named || board_default_id === 'default', 'unscoped directories open the default board')
  return named
    ? { blob_root: path.dirname(parent), session: base }
    : { blob_root: normalized, session: board_default_id }
}

const journal_storage_damage = (message: string): StorageError =>
  new StorageError('Damaged event journal.', { cause: new JournalDamage(message) })

function old_files_open(directory: string): OldFiles {
  assert(path.isAbsolute(directory), 'mirrored board files live in an absolute directory')
  assert(fs.statSync(directory).isDirectory(), 'mirrored board directory exists')
  return {
    mirror_header(name) {
      const bytes = file_read(directory, name, true)
      return bytes === null ? null : board_file_header(bytes)
    },
    header(name) {
      const bytes = file_read(directory, name, true)
      return bytes === null ? null : board_file_header(bytes)
    },
    read: (name) => file_read(directory, name),
    write(name, bytes, approval) {
      if (name === 'events.state') {
        const file = path.join(directory, name)
        const stat = fs.lstatSync(file, { throwIfNoEntry: false })
        if (stat && (!stat.isFile() || stat.nlink !== 1)) return
        const sqlite = journal_sqlite(file)
        if (sqlite) {
          try {
            const saved = journal_save(file, bytes, false)
            if (stat!.size <= 3 * event_journal_bytes_max) return saved
          } catch (error) {
            if (error instanceof AssertionError || !(error instanceof JournalDamage)) throw error
          }
        }
        if (approval || sqlite) {
          const staging = file + '.tmp'
          journal_save(staging, bytes, true)
          for (const suffix of ['-journal', '-wal', '-shm']) {
            fs.rmSync(file + suffix, { force: true })
          }
          directory_sync(directory)
          fs.renameSync(staging, file)
          directory_sync(directory)
          return
        }
      }
      file_replace(directory, name, bytes)
    },
    restore(name, bytes) {
      assert(board_file_holds(name), 'only held mirrors are restored')
      const file = path.join(directory, name)
      assert(path.dirname(file) === directory, 'mirrors live directly in the board directory')
      const stat = name === 'events.state'
        ? fs.lstatSync(file, { throwIfNoEntry: false }) : null
      if (stat && (!stat.isFile() || stat.nlink !== 1)) return
      if (bytes === null) {
        fs.rmSync(file, { force: true })
        if (name === 'events.state') fs.rmSync(file + '-journal', { force: true })
        directory_sync(directory)
        return
      }
      if (name === 'events.state' && journal_sqlite(file) &&
          journal_save(file, bytes, false, false)) return
      file_replace(directory, name, bytes)
      if (name === 'events.state') {
        fs.rmSync(file + '-journal', { force: true })
        directory_sync(directory)
      }
    },
  }
}

function working_copies_retire(directory: string, staged: readonly string[]): void {
  assert(path.isAbsolute(directory), 'working copies are retired by a full path')
  let retired = false

  for (const name of staged) {
    const file = path.join(directory, name)
    assert(path.dirname(file) === directory, 'working copies live directly in their directory')
    const left = fs.lstatSync(file, { throwIfNoEntry: false })

    if (left === undefined || left.isDirectory()) continue

    try {
      fs.rmSync(file, { force: true })
    } catch (error) {
      throw new StorageError(`Cannot retire the working copy of ${name}.`, { cause: error })
    }

    retired = true
  }

  if (!retired) return

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      directory_sync(directory)
      break
    } catch {}
  }
}

const data_working_copies: readonly string[] = [
  ...file_names.map((name) => `${name}.tmp`),
  'ways_open.json.tmp',
  'events.state.tmp-journal',
  'home.sqlite.tmp',
  'home.sqlite.tmp-journal',
  'home.sqlite.tmp-wal',
  'home.sqlite.tmp-shm',
]

export function home_working_copies_sweep(home: string): void {
  assert(path.isAbsolute(home), 'the context home is a definite place')
  working_copies_retire(home, ['profile.json.tmp'])
}

function file_replace_verified(directory: string, name: FileName, bytes: Uint8Array): void {
  assert(path.isAbsolute(directory), 'a verified write is in a definite directory')
  assert(name.length > 0, 'a verified write has a name')
  try {
    file_replace(directory, name, bytes)
  } catch (error) {
    if (error instanceof AssertionError) throw error
    if (name !== 'board.snapshot' && name !== 'native.journal' && name !== 'whiteboard.key' &&
        name !== 'takeover.key' && name !== 'drawing.image') throw error
    const written = file_read(directory, name)
    if (written === null || Buffer.compare(written, bytes) !== 0) throw error
  }
}

export function disk_open(directory: string): Disk {
  assert(path.isAbsolute(directory), 'data directory is an absolute path')
  private_folder_ensure(directory)
  assert(fs.statSync(directory).isDirectory(), 'the data directory exists')
  working_copies_retire(directory, data_working_copies)
  const old = old_files_open(directory)

  let held: BoardFile | undefined
  let active_tx: BoardFile | undefined
  const use = <T>(work: (file: BoardFile) => T) => {
    const current = active_tx ?? held
    if (current) return work(current)
    const file = board_file_open(directory, old)
    try {
      return work(file)
    } finally {
      file.close()
    }
  }
  const { blob_root, session } = board_location(directory)
  const { set_active, ...media } = blob_board_open(blob_root, directory, session)

  return {
    ...media,
    board_directory: () => directory,
    board_active(active) {
      assert(!active_tx, 'board lifecycle changes outside a transaction')
      assert(active === !held, 'a board holds one file from opening until close')
      if (active) held = board_file_open(directory, old)
      else {
        held!.close()
        held = undefined
      }
      set_active(active)
      return held
    },
    transaction<T>(work: () => T): T {
      const existing = active_tx ?? held
      if (existing) return existing.transaction(work)
      const file = board_file_open(directory, old)
      active_tx = file
      try {
        return file.transaction(work)
      } finally {
        active_tx = undefined
        file.close()
      }
    },
    journal_write(state, bytes, approval) {
      use((file) => file.write_journal(state, bytes, approval))
    },
    read(name) {
      if (board_file_holds(name)) return use((file) => file.read(name))
      if (name !== 'board.snapshot' && name !== 'native.journal') return file_read(directory, name)
      const bytes = use((file) =>
        name === 'board.snapshot' ? file.canvas_read() : file.revisions_read())
      return bytes ?? file_read(directory, name)
    },
    write_atomic(name, bytes, approval) {
      assert(file_names.includes(name), 'file name is known')
      if (board_file_holds(name)) return use((file) => file.write(name, bytes, approval))
      file_replace_verified(directory, name, bytes)
      if (name === 'board.snapshot') {
        const written = file_read(directory, name)
        assert(written !== null && Buffer.compare(written, bytes) === 0, 'snapshot matches')
      }
      if (name === 'board.snapshot' || name === 'native.journal') held?.mirror_stamp(name, bytes)
    },
  }
}

export function home_database_open(file: string, initialize: (db: Sqlite) => void): Sqlite {
  assert(path.isAbsolute(file), 'the home file has a definite directory')
  assert(path.basename(file) === 'home.sqlite', 'only the home database is installed here')
  const directory = path.dirname(file)
  private_folder_ensure(directory)
  const exists = journal_file_present(file)
  if (!exists) {
    const staging = file + '.tmp'
    for (const suffix of ['-journal', '-wal', '-shm']) {
      if (journal_file_present(file + suffix)) throw new StorageError('Incomplete home file.')
      fs.rmSync(staging + suffix, { force: true })
    }
    fs.rmSync(staging, { force: true })
    try {
      const db = journal_open(staging, true)
      try {
        initialize(db)
      } finally {
        db.close()
      }
      assert(fs.statSync(staging).size > 0, 'the imported database has a schema')
      fs.renameSync(staging, file)
      directory_sync_saved(file, () => directory_sync(directory))
    } finally {
      fs.rmSync(staging, { force: true })
    }
  }
  if ((fs.statSync(file).mode & 0o777) !== 0o600) fs.chmodSync(file, 0o600)
  return journal_open(file)
}

export const home_mirrors = [
  'devices.registry', 'ways_open.json', 'agents.state', 'profile.json',
] as const
export type HomeMirror = typeof home_mirrors[number]
export const profile_bytes_max = 512

export function mirror_present(directory: string, name: HomeMirror): boolean {
  assert(home_mirrors.includes(name), 'only a home file may be present')
  assert(path.isAbsolute(directory), 'a mirror has a definite directory')
  return fs.lstatSync(path.join(directory, name), { throwIfNoEntry: false }) !== undefined
}

export function mirror_read(directory: string, name: HomeMirror): Uint8Array | null {
  assert(home_mirrors.includes(name), 'only a home file may be read')
  assert(path.isAbsolute(directory), 'a mirror has a definite directory')
  const file = path.join(directory, name)
  const present = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!present) return null
  const profile = name === 'profile.json'
  const limit = profile
    ? profile_bytes_max
    : name === 'devices.registry' ? file_size_limits[name]! : 512 * 1024 + header_size_bytes_max
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  let descriptor: number
  try {
    descriptor = fs.openSync(file, flags)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw new StorageError(`Invalid ${name} file.`, { cause: error })
  }
  try {
    const opened = fs.fstatSync(descriptor)
    if (!opened.isFile() || opened.nlink !== 1 || opened.size > limit ||
        opened.dev !== present.dev || opened.ino !== present.ino) {
      if (profile) return null
      throw new StorageError(`Invalid ${name} file.`)
    }
    let bytes: Uint8Array
    try {
      bytes = file_bytes_read(descriptor, limit + 1)
    } catch (error) {
      throw new StorageError(`Cannot read ${name}.`, { cause: error })
    }
    if (bytes.length > limit) {
      if (profile) return null
      throw new StorageError(`Invalid ${name} file.`)
    }
    return bytes
  } finally {
    fs.closeSync(descriptor)
  }
}

export function mirror_write(directory: string, name: HomeMirror, bytes: Uint8Array | null) {
  assert(home_mirrors.includes(name), 'only a home file is mirrored')
  assert(path.isAbsolute(directory), 'a mirror has a definite directory')
  private_folder_ensure(directory)
  if (bytes !== null) {
    assert(bytes.length > 0, 'even an empty registry or list has a representation')
    return file_replace(directory, name, bytes)
  }
  assert(name === 'agents.state', 'only the agent state is removed')
  fs.rmSync(path.join(directory, name), { force: true })
  directory_sync(directory)
}

function file_read(directory: string, name: FileName, header = false): Uint8Array | null {
  assert(file_names.includes(name), 'file name is known')
  const mirror = name === 'board.snapshot' || name === 'native.journal'
  assert(!header || board_file_holds(name) || mirror, 'only mirrors are stamped')
  const file = path.join(directory, name)
  assert(path.dirname(file) === directory, 'files live directly in the data directory')

  if (name === 'whiteboard.key') return key_read(file)

  if (name in file_size_limits) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })

    if (!stat) return null

    const plain = stat.isFile() && stat.nlink === 1

    if (name === 'events.state' && plain && journal_sqlite(file)) {
      return events_read(file, stat.size, header)
    }

    if (!plain || stat.size > file_size_limits[name]!) {
      if (header) return new Uint8Array()
      if (plain && (name === 'follow.state' || name === 'todos.state')) return null
      if (name === 'events.state' && !plain) {
        throw journal_storage_damage('Invalid event journal file.')
      }
      throw new StorageError(`Invalid ${name} file.`)
    }

    if (header) {
      const head = file_head(file, header_size_bytes_max, stat)
      const size = Number(board_file_header(head).split(' ')[4])
      return head.indexOf(newline) + 1 + size === stat.size ? head : new Uint8Array()
    }

    const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    const descriptor = fs.openSync(file, flags)
    try {
      const held = fs.fstatSync(descriptor)
      if (!held.isFile() || held.nlink !== 1 || held.size > file_size_limits[name]! ||
          held.dev !== stat.dev || held.ino !== stat.ino) {
        throw new StorageError(`Invalid ${name} file.`)
      }
      return file_bytes_read(descriptor, held.size)
    } finally {
      fs.closeSync(descriptor)
    }
  } else {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return null
    const plain = stat.isFile() && stat.nlink === 1
    if (name.endsWith('.state') || name.endsWith('.archive')) {
      const max_bytes = 32 * 1024 * 1024
      if (!plain || stat.size > max_bytes) {
        throw new StorageError(`Invalid ${name} size.`)
      }
    } else if (!plain) throw new StorageError(`Invalid ${name} file.`)
    return ordinary_file_read(file, name, stat)
  }
}

function ordinary_file_read(file: string, name: FileName, stat: fs.Stats): Uint8Array {
  assert(path.isAbsolute(file), 'a state file is named in full')
  assert(name.length > 0, 'a state file has a name')
  assert(stat.nlink >= 1, 'a checked state file has a name')
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  const descriptor = fs.openSync(file, flags)
  try {
    const held = fs.fstatSync(descriptor)
    if (!held.isFile() || held.nlink !== 1 || held.dev !== stat.dev || held.ino !== stat.ino) {
      throw new StorageError(`Invalid ${name} file.`)
    }
    if ((name.endsWith('.state') || name.endsWith('.archive')) &&
        held.size > 32 * 1024 * 1024) {
      throw new StorageError(`Invalid ${name} size.`)
    }
    return new Uint8Array(fs.readFileSync(descriptor))
  } finally {
    fs.closeSync(descriptor)
  }
}

function events_read(file: string, size: number, header = false): Uint8Array {
  assert(size > 0, 'a SQLite journal has a header')
  try {
    const over = size > 3 * event_journal_bytes_max
    const bytes = journal_read(file, event_journal_bytes_max, header || over)
    if (over) throw new JournalDamage('Invalid event journal size.')
    assert(bytes.length <= event_journal_bytes_max, 'the logical envelope fits')
    return bytes
  } catch (cause) {
    const message = cause instanceof JournalDamage
      ? 'Damaged event journal.' : 'Refused event journal.'
    throw new StorageError(message, { cause })
  }
}

export function file_remove(file: string): void {
  assert(path.isAbsolute(file), 'a file is removed by its whole name')
  fs.rmSync(file, { force: true })
  const parent = path.dirname(file)
  if (fs.existsSync(parent)) directory_sync(parent)
  assert(!fs.existsSync(file), 'the file is gone')
}

function directory_sync_saved(file: string, sync: () => void): void {
  try {
    sync()
  } catch (error) {
    if (error instanceof AssertionError) throw error
    const saved = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!saved?.isFile() || saved.size === 0) throw error
  }
}

export function file_replace(directory: string, name: string, bytes: Uint8Array): void {
  assert(bytes.byteLength > 0, 'a file is never written empty')
  const file = path.join(directory, name)
  const file_temporary = `${file}.tmp`
  assert(path.dirname(file) === directory, 'files live directly in their directory')

  try {
    fs.rmSync(file_temporary, { force: true })
    const descriptor = fs.openSync(file_temporary, 'wx', 0o600)

    try {
      try {
        fs.writeFileSync(descriptor, bytes)
        fs.fsyncSync(descriptor)
      } finally {
        fs.closeSync(descriptor)
      }

      fs.renameSync(file_temporary, file)
    } finally {
      fs.rmSync(file_temporary, { force: true })
    }

    directory_sync(directory)

    assert(fs.statSync(file).size === bytes.byteLength, 'the whole file was written')
    assert(!fs.existsSync(file_temporary), 'the temporary file was renamed away')
  } catch (error) {
    if (error instanceof AssertionError || error instanceof StorageError) throw error
    throw new StorageError(`Cannot write ${name}.`, { cause: error })
  }
}

export const pictures_directory = 'pictures'
export const videos_directory = 'videos'

export function file_head(
  file: string, limit = video_head_bytes, expected: fs.Stats | null = null,
): Uint8Array {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  const descriptor = fs.openSync(file, flags)

  try {
    const held = fs.fstatSync(descriptor)
    if (!held.isFile() ||
        (expected !== null && (held.dev !== expected.dev || held.ino !== expected.ino))) {
      throw new StorageError('Invalid file.')
    }
    const head = new Uint8Array(limit)
    const read = fs.readSync(descriptor, head, 0, head.length, 0)
    assert(read <= head.length, 'no more is read than asked for')
    return head.subarray(0, read)
  } finally {
    fs.closeSync(descriptor)
  }
}

function board_files_on_disk() {
  assert(board_file_held.every((name) => board_file_names.includes(name)),
    'every old file leaves with its board database')
  return [
    ...board_file_names,
    ...board_file_names.map((name) => `${name}.tmp`),
    'events.state-journal',
    'events.state.tmp-journal',
    board_file_name,
    `${board_file_name}-wal`,
    `${board_file_name}-shm`,
    `${board_file_name}-journal`,
  ]
}

const root_marker_names = [
  'sessions',
  pictures_directory,
  videos_directory,
  'whiteboard.key',
  'takeover.key',
  'bindings',
  'sessions.registry.tmp',
  'wake.registry',
  'wake.registry.tmp',
  'follow.state',
  'follow.state.tmp',
  'todos.state',
  'todos.state.tmp',
  'stream.state',
  'stream.state.tmp',
  'workflows.state',
  'workflows.state.tmp',
  'starts.state',
  'starts.state.tmp',
  'browser.pairings',
  'browser.pairings.tmp',
  'devices.registry',
  'devices.registry.tmp',
  'agents.state',
  'agents.state.tmp',
  'summaries.state', 'summaries.state.tmp',
]

const bootstrap_board_files = ['board.snapshot', 'native.journal']
const bootstrap_staging_files = [
  ...bootstrap_board_files.map((name) => `${name}.tmp`),
  'sessions.registry.tmp',
]
const bootstrap_files = [...bootstrap_board_files, ...bootstrap_staging_files]
const bootstrap_kept_files = [...bootstrap_files, 'native.generation']
const root_storage_files = () => [
  ...root_marker_names,
  blob_directory,
  blob_index_file,
  `${blob_index_file}-wal`,
  `${blob_index_file}-shm`,
  `${blob_index_file}-journal`,
  ...board_files_on_disk(),
]

function root_bootstrap_only(root: string): boolean {
  assert(path.isAbsolute(root), 'bootstrap cleanup has an absolute root')
  const names = [...new Set([...root_storage_files(), ...bootstrap_kept_files])]
  assert(names.includes(board_file_name), 'an old board database is never abandoned boot data')
  assert(names.length >= root_marker_names.length, 'bootstrap checking includes every root marker')
  const present = names.filter(
    (name) => fs.lstatSync(path.join(root, name), { throwIfNoEntry: false }) !== undefined,
  )
  assert(present.length <= names.length, 'leftovers are among the named root files')
  if (present.some((name) => !bootstrap_kept_files.includes(name))) return false
  return present.every((name) => {
    const entry = fs.lstatSync(path.join(root, name), { throwIfNoEntry: false })
    return entry !== undefined && entry.isFile() && entry.nlink === 1
  })
}

function root_bootstrap_retire(root: string): void {
  assert(path.isAbsolute(root), 'bootstrap retire has an absolute root')
  for (const name of bootstrap_files) fs.rmSync(path.join(root, name), { force: true })
  assert(
    bootstrap_files.every(
      (name) => fs.lstatSync(path.join(root, name), { throwIfNoEntry: false }) === undefined,
    ),
    'a retired bootstrap keeps only its fence marker',
  )
  try {
    directory_sync(root)
  } catch (error) {
    if (error instanceof AssertionError) throw error
    if (bootstrap_files.some(
        (name) => fs.lstatSync(path.join(root, name), { throwIfNoEntry: false }) !== undefined,
      )) throw error
  }
}

export function session_storage(root: string) {
  assert(path.isAbsolute(root), 'session storage has an absolute root')
  const parent = path.join(root, 'sessions')
  const location = (id: string) => {
    assert(board_id_pattern.test(id) && id !== board_default_id, 'a separate session id')

    for (const directory of [parent, path.join(parent, id)]) {
      const stat = fs.lstatSync(directory, { throwIfNoEntry: false })

      if (stat && !stat.isDirectory()) throw new StorageError('Unsafe board directory.')
    }

    return path.join(parent, id)
  }

  return {
    root_bootstrap_only: () => root_bootstrap_only(root),
    root_bootstrap_retire: () => root_bootstrap_retire(root),
    root_unused: () => root_storage_files().every(
      (name) => !fs.lstatSync(path.join(root, name), { throwIfNoEntry: false }),
    ),
    disk_board: (id: string) => disk_open(location(id)),
    disk_exists: (id: string) => fs.existsSync(location(id)),
    disk_unlisted_remove: (listed: ReadonlySet<string>) =>
      unlisted_files_remove(root, parent, listed),
    disk_remove(id: string) {

      try {
        if (id === board_default_id) {
          board_files_unlink(root, true)
          blob_board_remove(root, board_default_id)
          return
        }

        const directory = location(id)
        assert(path.dirname(directory) === parent, 'cleanup stays in the session namespace')

        if (fs.existsSync(directory)) session_files_remove(directory)

        blob_board_remove(root, id)

        if (fs.existsSync(parent)) directory_sync(parent)
      } catch (error) {
        if (error instanceof AssertionError || error instanceof StorageError) throw error

        throw new StorageError('Cannot finish deleted board cleanup. Check session storage.')
      }
    },
  }
}

function unlisted_files_remove(
  root: string, parent: string, listed: ReadonlySet<string>,
): void {
  assert(path.isAbsolute(root), 'unlisted cleanup has an absolute root')
  assert(path.basename(parent) === 'sessions', 'unlisted cleanup names session directories')

  try {
    if (!listed.has(board_default_id)) {
      board_files_unlink(root, true)
      blob_board_remove(root, board_default_id)
    }

    const stat = fs.lstatSync(parent, { throwIfNoEntry: false })

    if (!stat) return

    if (!stat.isDirectory()) throw new StorageError('Unsafe board directory.')

    for (const name of fs.readdirSync(parent)) {
      if (!board_id_pattern.test(name) || name === board_default_id || listed.has(name)) continue

      const directory = path.join(parent, name)
      const entry = fs.lstatSync(directory, { throwIfNoEntry: false })

      if (!entry) continue

      if (!entry.isDirectory()) throw new StorageError('Unsafe board directory.')

      session_files_remove(directory)
      blob_board_remove(root, name)
    }

    if (fs.existsSync(parent)) directory_sync(parent)
  } catch (error) {
    if (error instanceof AssertionError || error instanceof StorageError) throw error

    throw new StorageError('Cannot finish deleted board cleanup. Check session storage.')
  }
}

function session_files_remove(directory: string): void {
  board_files_unlink(directory)

  try {
    fs.rmdirSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error
  }
}

function board_files_unlink(directory: string, parent_may_link = false): void {
  media_dir_unlink(path.join(directory, pictures_directory), pictures_directory, (name) => {
    const hash = name.endsWith('.tmp') ? name.slice(0, -'.tmp'.length) : name
    return picture_hash_pattern.test(hash) || name.startsWith(blob_link_prefix)
  }, parent_may_link)
  media_dir_unlink(
    path.join(directory, videos_directory),
    videos_directory,
    (name) => video_name_valid(name) || name.startsWith(blob_link_prefix),
    parent_may_link,
  )

  for (const name of board_files_on_disk()) {
    const file = path.join(directory, name)
    assert(path.dirname(file) === directory, 'only direct board files are removed')
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory()) {
      fs.rmSync(file, { force: true })
    }
  }

  directory_sync(directory)
}

function media_directory_same(entry: string, stat: fs.Stats): boolean {
  const current = fs.lstatSync(entry, { throwIfNoEntry: false })
  return current !== undefined && current.isDirectory() &&
    current.dev === stat.dev && current.ino === stat.ino
}

function media_dir_unlink(
  directory: string, expected: string, owned: (name: string) => boolean,
  parent_may_link = false,
): void {
  assert(path.basename(directory) === expected, 'only the named media directory is emptied')
  assert(path.isAbsolute(directory), 'the directory is named in full')
  const parent = path.dirname(directory)
  const flags = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW
  const parent_flags = parent_may_link
    ? fs.constants.O_RDONLY | fs.constants.O_DIRECTORY : flags
  let parent_fd: number
  try {
    parent_fd = fs.openSync(parent, parent_flags)
  } catch {
    if (!fs.lstatSync(directory, { throwIfNoEntry: false })) return
    throw new StorageError(`Unsafe ${expected} directory.`)
  }
  try {
    const entry = path.join(folder_held(parent_fd, parent), expected)
    const stat = fs.lstatSync(entry, { throwIfNoEntry: false })
    if (!stat) return
    if (!stat.isDirectory()) throw new StorageError(`Unsafe ${expected} directory.`)
    let fd: number
    try {
      fd = fs.openSync(entry, flags)
    } catch {
      throw new StorageError(`Unsafe ${expected} directory.`)
    }
    try {
      const opened = fs.fstatSync(fd)
      if (!opened.isDirectory() || opened.dev !== stat.dev || opened.ino !== stat.ino) {
        throw new StorageError(`Unsafe ${expected} directory.`)
      }
      const held = folder_held(fd, entry)
      for (const name of fs.readdirSync(directory)) {
        if (!owned(name)) continue
        if (!media_directory_same(entry, opened)) {
          throw new StorageError(`Unsafe ${expected} directory.`)
        }
        fs.rmSync(path.join(held, name), { force: true })
      }
      if (!media_directory_same(entry, opened)) {
        throw new StorageError(`Unsafe ${expected} directory.`)
      }
      try {
        fs.rmdirSync(entry)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error
      }
    } finally {
      fs.closeSync(fd)
    }
  } finally {
    fs.closeSync(parent_fd)
  }
}

function key_read(file: string): Uint8Array | null {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  let fd: number

  try {
    fd = fs.openSync(file, flags)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null

    throw new StorageError('Cannot open the private whiteboard key.')
  }

  try {
    const stat = fs.fstatSync(fd)

    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size !== 64 ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o777) !== 0o600
    )
      throw new StorageError('Unsafe whiteboard key file.')

    const bytes = new Uint8Array(64)

    if (fs.readSync(fd, bytes) !== bytes.length) {
      throw new StorageError('Incomplete whiteboard key.')
    }

    assert(bytes.byteLength === 64, 'a whole key is 64 characters')
    return bytes
  } finally {
    fs.closeSync(fd)
  }
}

export function file_open_private(file: string): number | null {
  assert(path.isAbsolute(file), 'the private file is named in full')
  try {
    return fs.openSync(
      file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW,
    )
  } catch {
    return null
  }
}

export function file_text_read(descriptor: number, bytes_max: number): string {
  assert(bytes_max > 0, 'the byte bound is positive')
  const buffer = Buffer.alloc(bytes_max)
  let size = 0
  while (size < buffer.length) {
    const read = fs.readSync(descriptor, buffer, size, buffer.length - size, null)
    if (read <= 0) break
    size += read
  }
  return buffer.subarray(0, size).toString('utf8')
}

export function directory_ordinary(directory: string): boolean {
  assert(path.isAbsolute(directory), 'the directory is named in full')
  return fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() === true
}

const links_followed_max = 40

export function directory_trusted(directory: string): boolean {
  assert(path.isAbsolute(directory), 'the directory is named in full')
  if (!directory_ordinary(directory)) return false
  const { root } = path.parse(directory)
  const names = (whole: string) => whole.slice(root.length).split(path.sep).filter(Boolean)
  let left = names(directory)
  if (left.length === 0) return false
  let current = root
  let links = 0
  while (left.length > 0) {
    const next = path.join(current, left.shift()!)
    const stat = fs.lstatSync(next, { throwIfNoEntry: false })
    if (stat === undefined || !owner_trusted(stat)) return false
    if (stat.isSymbolicLink()) {
      links += 1
      if (links > links_followed_max) return false
      left = [...names(path.resolve(current, fs.readlinkSync(next))), ...left]
      current = root
      continue
    }
    if (!stat.isDirectory() || !others_kept_out(stat, left.length === 0)) return false
    current = next
  }
  assert(links <= links_followed_max, 'the links followed are bounded')
  return current === fs.realpathSync(directory)
}

function owner_trusted(stat: fs.Stats): boolean {
  const uid = process.getuid?.()
  assert(uid === undefined || uid >= 0, 'a user has a number')
  assert(stat.uid >= 0, 'an owner has a number')
  return uid === undefined || stat.uid === uid || stat.uid === 0
}

function others_kept_out(stat: fs.Stats, last: boolean): boolean {
  assert(stat.isDirectory(), 'only a folder holds names')
  assert(!stat.isSymbolicLink(), 'a link is followed, not judged')
  const sticky = stat.uid === 0 && (stat.mode & 0o1000) !== 0
  return (stat.mode & 0o022) === 0 || (sticky && !last)
}

export type OwnedFile = { readonly descriptor: number; readonly size: number }

export function file_open_owned(file: string, bytes_left: number): OwnedFile | null {
  assert(bytes_left >= 0, 'the byte budget left is not negative')
  let descriptor: number
  try {
    descriptor = fs.openSync(
      file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW,
    )
  } catch {
    return null
  }

  const uid = process.getuid?.()
  const stat = fs.fstatSync(descriptor)
  if (
    !stat.isFile() || stat.nlink !== 1 || stat.size > bytes_left ||
    (uid !== undefined && stat.uid !== uid && stat.uid !== 0) ||
    (stat.mode & 0o022) !== 0
  ) {
    fs.closeSync(descriptor)
    return null
  }
  return { descriptor, size: stat.size }
}

export const config_bytes_max = 8 * 1024 * 1024
export const config_folder_flags =
  fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW
export const config_file_flags =
  fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK

export function file_config_contents(descriptor: number, bytes_max: number): string {
  assert(bytes_max > 0, 'the byte bound is positive')
  const text = fs.readFileSync(descriptor, 'utf8')
  if (Buffer.byteLength(text, 'utf8') > bytes_max) throw new StorageError('Config file too large.')
  return text
}

export type ConfigLink =
  | { readonly kind: 'none' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'link'; readonly stamp: string }

export function file_config_link(file: string, bytes_max: number): ConfigLink {
  assert(path.isAbsolute(file), 'a linked config has a definite place')
  assert(bytes_max > 0 && bytes_max <= config_bytes_max, 'a link snapshot is bounded')
  let link: fs.Stats | undefined
  try {
    link = fs.lstatSync(file, { throwIfNoEntry: false })
  } catch {
    return { kind: 'refused' }
  }
  if (link === undefined || !link.isSymbolicLink()) return { kind: 'none' }
  let target: string
  try {
    target = fs.readlinkSync(file)
  } catch {
    return { kind: 'refused' }
  }
  let at: fs.Stats | undefined
  let digest = ''
  try {
    at = fs.statSync(file, { throwIfNoEntry: false })
    if (at !== undefined && at.isFile() && at.nlink === 1 && at.size <= bytes_max) {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
      try {
        const open = fs.fstatSync(fd)
        at = open
        if (open.isFile() && open.nlink === 1 && open.size <= bytes_max) {
          const text = file_config_contents(fd, bytes_max)
          digest = createHash('sha256').update(text).digest('hex')
        }
      } finally {
        fs.closeSync(fd)
      }
    }
  } catch {}
  const shape = at === undefined
    ? 'none'
    : `${at.dev}:${at.ino}:${at.size}:${at.mode & 0o777}`
  return { kind: 'link', stamp: `${link.dev}:${link.ino}:${target}\0${shape}:${digest}` }
}

export function file_bytes_read(
  descriptor: number, bytes_max: number,
): Uint8Array<ArrayBuffer> {
  assert(bytes_max >= 0, 'the byte bound is not negative')
  const buffer = new Uint8Array(new ArrayBuffer(bytes_max))
  let size = 0
  while (size < buffer.length) {
    const read = fs.readSync(descriptor, buffer, size, buffer.length - size, null)
    if (read <= 0) break
    size += read
  }
  return buffer.subarray(0, size)
}

export function directory_sync(directory: string): void {
  assert(fs.statSync(directory).isDirectory(), 'the data directory is a directory')
  const descriptor = fs.openSync(directory, 'r')

  try {
    fs.fsyncSync(descriptor)
  } finally {
    fs.closeSync(descriptor)
  }
}

export type FileStat = {
  readonly is_file: boolean
  readonly is_dir: boolean
  readonly size: number
  readonly dev: number
  readonly ino: number
  readonly nlink: number
  readonly mtime_ms: number
}

export type StagedUpload = {
  write(chunk: Uint8Array): Promise<void>
  sync(): Promise<void>
  close(): Promise<void>
}

const stat_view = (stat: fs.Stats): FileStat => ({
  is_file: stat.isFile(),
  is_dir: stat.isDirectory(),
  size: stat.size,
  dev: stat.dev,
  ino: stat.ino,
  nlink: stat.nlink,
  mtime_ms: stat.mtimeMs,
})

const folder_open_flags =
  fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW |
  (fs.constants.O_NONBLOCK ?? 0)

export function folder_canonical(folder: string): string {
  let current = path.resolve(folder)
  const missing: string[] = []
  while (!fs.existsSync(current)) {
    missing.unshift(path.basename(current))
    current = path.dirname(current)
  }
  return path.join(fs.realpathSync(current), ...missing)
}

export async function folder_hold(
  folder: string, create: boolean,
): Promise<{ readonly held: string; readonly close: () => void } | null> {
  assert(path.isAbsolute(folder), 'a held folder is named by its absolute path')
  const target = path.resolve(folder)
  const root = path.parse(target).root
  let current = root
  let fd = fs.openSync(root, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY)
  let held = folder_held(fd, root)
  try {
    for (const part of target.slice(root.length).split(path.sep).filter(Boolean)) {
      const next = path.join(held, part)
      try {
        if (create) await blob_files.mkdir_async(next)
        const opened = fs.openSync(next, folder_open_flags)
        fs.closeSync(fd)
        fd = opened
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (create) throw error
        if (code === 'ENOENT') {
          fs.closeSync(fd)
          return null
        }
        if (code === 'ENOTDIR' || code === 'ELOOP') {
          if (fs.lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink() !== true) {
            fs.closeSync(fd)
            return null
          }
        }
        throw error
      }
      current = path.join(current, part)
      held = folder_held(fd, current)
    }
    if (create || fs.existsSync(target)) private_folder_ensure(held)
    return { held, close: () => fs.closeSync(fd) }
  } catch (error) {
    fs.closeSync(fd)
    throw error
  }
}

export const blob_files = {
  lstat_sync: (file: string): FileStat | null => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    return stat ? stat_view(stat) : null
  },
  lstat_async: async (file: string): Promise<FileStat | null> => {
    try {
      return stat_view(await fs.promises.lstat(file))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  },
  stat_size_async: async (file: string): Promise<number> => (await fs.promises.stat(file)).size,
  mkdir_sync: (dir: string, recursive = false): void => {
    try {
      fs.mkdirSync(dir, { recursive, mode: 0o700 })
    } catch (error) {
      if (recursive || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  },
  mkdir_async: async (dir: string, recursive = false): Promise<void> => {
    try {
      await fs.promises.mkdir(dir, { recursive, mode: 0o700 })
    } catch (error) {
      if (recursive || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  },
  create_sync: (file: string): void => {
    try {
      fs.closeSync(fs.openSync(file, 'wx', 0o600))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  },
  readdir_sync: (dir: string): string[] => fs.readdirSync(dir),
  rmdir_sync: (dir: string): void => fs.rmdirSync(dir),
  readdir_async: (dir: string): Promise<string[]> => fs.promises.readdir(dir),
  read_bytes_sync: (file: string): Uint8Array => new Uint8Array(fs.readFileSync(file)),
  read_text_sync: (file: string): string => {
    const descriptor = fs.openSync(
      file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0),
    )
    try {
      const stat = fs.fstatSync(descriptor)
      if (!stat.isFile() || stat.nlink !== 1) throw new StorageError('Invalid file.')
      return fs.readFileSync(descriptor, 'utf8')
    } finally {
      fs.closeSync(descriptor)
    }
  },
  read_text_async: (file: string, shown: string): Promise<string> =>
    fs.promises.readFile(Object.assign(pathToFileURL(file), { toString: () => shown }), {
      encoding: 'utf8',
      flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0),
    }),
  write_text_async: async (file: string, text: string): Promise<void> => {
    const temporary = `${file}.tmp`
    try {
      fs.rmSync(temporary, { force: true, recursive: true })
      await fs.promises.writeFile(temporary, text, { flag: 'wx', mode: 0o600 })
      const descriptor = fs.openSync(temporary, 'r+')
      try {
        fs.fsyncSync(descriptor)
      } finally {
        fs.closeSync(descriptor)
      }
      await fs.promises.rename(temporary, file)
    } finally {
      fs.rmSync(temporary, { force: true, recursive: true })
    }
    directory_sync(path.dirname(file))
  },
  append_text_async: async (file: string, text: string): Promise<void> => {
    const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT |
      fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0)
    const handle = await fs.promises.open(file, flags, 0o600)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('notes are not an ordinary file')
      await handle.writeFile(text)
    } finally {
      await handle.close()
    }
  },
  rm_sync: (target: string, recursive = false): void =>
    fs.rmSync(target, { recursive, force: true }),
  rm_async: (target: string, recursive = false): Promise<void> =>
    fs.promises.rm(target, { recursive, force: true }),
  link_sync: (from: string, to: string): void => fs.linkSync(from, to),
  link_async: (from: string, to: string): Promise<void> => fs.promises.link(from, to),
  rename_sync: (from: string, to: string): void => fs.renameSync(from, to),
  rename_async: (from: string, to: string): Promise<void> => fs.promises.rename(from, to),
  utimes_sync: (file: string, ms: number): void => fs.utimesSync(file, ms / 1000, ms / 1000),
  utimes_async: (file: string, ms: number): Promise<void> =>
    fs.promises.utimes(file, ms / 1000, ms / 1000),
}

export function file_sha256_sync(
  file: string, max_bytes: number,
): { sha256: string; bytes: number } {
  assert(path.isAbsolute(file), 'hashed file uses an absolute path')
  assert(max_bytes > 0, 'hashed file size is bounded')
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    const hash = createHash('sha256')
    const chunk = new Uint8Array(64 * 1024)
    let bytes = 0
    for (;;) {
      const read = fs.readSync(fd, chunk, 0, chunk.byteLength, null)
      if (read === 0) break
      bytes += read
      if (bytes > max_bytes) break
      hash.update(chunk.subarray(0, read))
    }
    return { sha256: hash.digest('hex'), bytes }
  } finally {
    fs.closeSync(fd)
  }
}

export function file_stage_bytes_sync(temp: string, bytes: Uint8Array): void {
  assert(path.isAbsolute(temp), 'staged bytes live at an absolute path')
  assert(bytes.byteLength > 0, 'staged bytes are nonempty')
  const fd = fs.openSync(temp, 'wx', 0o600)
  try {
    fs.writeFileSync(fd, bytes)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

export async function file_stage_bytes_async(temp: string, bytes: Uint8Array): Promise<void> {
  assert(path.isAbsolute(temp), 'staged bytes live at an absolute path')
  assert(bytes.byteLength > 0, 'staged bytes are nonempty')
  const handle = await fs.promises.open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export function file_stage_copy_sync(
  source: string, temp: string, expected_bytes: number, modified_ms: number,
): void {
  assert(path.isAbsolute(source) && path.isAbsolute(temp), 'staged copy uses absolute paths')
  assert(expected_bytes > 0, 'staged copy has bounded positive size')
  const src = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    const dst = fs.openSync(temp, 'wx', 0o600)
    try {
      const chunk = new Uint8Array(64 * 1024)
      let copied = 0
      for (;;) {
        const read = fs.readSync(src, chunk, 0, chunk.byteLength, null)
        if (read === 0) break
        for (let at = 0; at < read; ) at += fs.writeSync(dst, chunk, at, read - at)
        copied += read
      }
      if (copied !== expected_bytes) throw new StorageError('Incomplete media file.')
      if (modified_ms > 0) fs.futimesSync(dst, modified_ms / 1000, modified_ms / 1000)
      fs.fsyncSync(dst)
    } finally {
      fs.closeSync(dst)
    }
  } finally {
    fs.closeSync(src)
  }
}

export async function file_stage_copy_async(
  source: string, temp: string, expected_bytes: number, modified_ms: number,
): Promise<void> {
  assert(path.isAbsolute(source) && path.isAbsolute(temp), 'staged copy uses absolute paths')
  assert(expected_bytes > 0, 'staged copy has bounded positive size')
  const src = await fs.promises.open(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    const dst = await fs.promises.open(temp, 'wx', 0o600)
    try {
      const chunk = new Uint8Array(64 * 1024)
      let copied = 0
      for (;;) {
        const { bytesRead } = await src.read(chunk, 0, chunk.byteLength, null)
        if (bytesRead === 0) break
        for (let at = 0; at < bytesRead; ) {
          const { bytesWritten } = await dst.write(chunk, at, bytesRead - at)
          at += bytesWritten
        }
        copied += bytesRead
      }
      if (copied !== expected_bytes) throw new StorageError('Incomplete media file.')
      if (modified_ms > 0) await dst.utimes(modified_ms / 1000, modified_ms / 1000)
      await dst.sync()
    } finally {
      await dst.close()
    }
  } finally {
    await src.close()
  }
}

export async function file_upload_open_async(file: string): Promise<StagedUpload> {
  assert(path.isAbsolute(file), 'upload file lives at an absolute path')
  const handle = await fs.promises.open(file, 'wx', 0o600)
  assert(fs.lstatSync(file).isFile(), 'opened upload is a regular file')
  return {
    write: async (chunk) => {
      for (let at = 0; at < chunk.byteLength; ) {
        at += (await handle.write(chunk, at)).bytesWritten
      }
    },
    sync: () => handle.sync(),
    close: () => handle.close(),
  }
}


export function file_create_exclusive(file: string, text: string): boolean {
  assert(path.isAbsolute(file), 'a file is created under an absolute path')
  assert(text.length > 0, 'a created file is not empty')
  try {
    fs.writeFileSync(file, text, { flag: 'wx' })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}
